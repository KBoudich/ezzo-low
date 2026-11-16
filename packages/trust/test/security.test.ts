import { describe, expect, test } from "bun:test";
import { requestActionsToken } from "../scripts/verify-oidc";
import {
  createJwksSource,
  type OidcFailureReason,
  type OidcOptions,
  OidcVerificationError,
  parseGithubId,
  parseSubject,
  verifyGithubOidcToken,
} from "../src/oidc";
import { oidcRoleTemplate } from "../src/role-template";
import { parseWebhookEvent, verifyWebhookSignature } from "../src/webhook";
import { githubOidcExampleHeader, githubOidcExamplePayload } from "./fixtures/github-oidc-example";

const fixedNow = 1_800_000_000;
const claims = {
  ...githubOidcExamplePayload,
  aud: "api.ezzo.test",
  exp: fixedNow + 60,
  nbf: fixedNow - 60,
  iat: fixedNow,
};
let keysPromise:
  | Promise<{ privateKey: CryptoKey; publicKey: JsonWebKey & { kid: string } }>
  | undefined;
async function testKeys(): Promise<{
  privateKey: CryptoKey;
  publicKey: JsonWebKey & { kid: string };
}> {
  keysPromise ??= (async () => {
    const pair = await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    );
    return {
      privateKey: pair.privateKey,
      publicKey: {
        ...(await crypto.subtle.exportKey("jwk", pair.publicKey)),
        kid: "example-key-id",
        alg: "RS256",
        use: "sig",
      },
    };
  })();
  return keysPromise;
}
function b64(data: Uint8Array): string {
  let value = "";
  for (const byte of data) value += String.fromCharCode(byte);
  return btoa(value).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
async function token(
  payload: Record<string, unknown> = claims,
  header: Record<string, unknown> = githubOidcExampleHeader,
  privateKey?: CryptoKey,
): Promise<string> {
  const key = privateKey ?? (await testKeys()).privateKey;
  const encodedHeader = b64(new TextEncoder().encode(JSON.stringify(header)));
  const encodedPayload = b64(new TextEncoder().encode(JSON.stringify(payload)));
  const body = `${encodedHeader}.${encodedPayload}`;
  const sig = new Uint8Array(
    await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(body)),
  );
  return `${body}.${b64(sig)}`;
}
const options: OidcOptions = {
  audience: "api.ezzo.test",
  expected: { owner: "octo-org", repo: "octo-repo" },
  now: () => fixedNow * 1000,
  jwks: async () => ({ keys: [(await testKeys()).publicKey] }),
};
async function rejectsReason(
  value: string,
  reason: OidcFailureReason,
  opts = options,
): Promise<void> {
  try {
    await verifyGithubOidcToken(value, opts);
    throw new Error("unexpected acceptance");
  } catch (error) {
    expect(error).toBeInstanceOf(OidcVerificationError);
    expect((error as OidcVerificationError).reason).toBe(reason);
  }
}

describe("webhook authentication and event parsing", () => {
  test("accepts only the HMAC over the caller's exact raw bytes", async () => {
    const body = new TextEncoder().encode('{"ok":true}');
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode("secret"),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, body));
    const hex = [...signature].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    expect(
      await verifyWebhookSignature({ secret: "secret", body, signatureHeader: `sha256=${hex}` }),
    ).toBe(true);
    expect(
      await verifyWebhookSignature({
        secret: "secret",
        body: new TextEncoder().encode('{ "ok": true }'),
        signatureHeader: `sha256=${hex}`,
      }),
    ).toBe(false);
  });
  test("returns false for malformed signatures and does not expose secrets in errors", async () => {
    const secret = "SENSITIVE_TEST_SECRET";
    for (const signatureHeader of [undefined, "sha1=00", "sha256=00", `sha256=${"z".repeat(64)}`])
      expect(
        await verifyWebhookSignature({ secret, body: new Uint8Array(), signatureHeader }),
      ).toBe(false);
    expect(
      await verifyWebhookSignature({
        secret: "",
        body: new Uint8Array(),
        signatureHeader: `sha256=${"0".repeat(64)}`,
      }),
    ).toBe(false);
    const hostileToken = `TOKEN_WITH_SECRET_${secret}`;
    try {
      await verifyGithubOidcToken(hostileToken, { ...options, audience: secret });
    } catch (error) {
      expect(String(error)).not.toContain(secret);
      expect(String(error)).not.toContain(hostileToken);
    }
  });
  test("ignores unknown event names and validates supported event fields", () => {
    expect(parseWebhookEvent("made_up", {})).toEqual({ kind: "ignored" });
    expect(() => parseWebhookEvent("push", {})).toThrow();
  });
});

describe("OIDC attack resistance", () => {
  test("parses only positive safe GitHub IDs from numbers or canonical decimal strings", () => {
    const cases: Array<[unknown, number | undefined]> = [
      ["74", 74],
      [74, 74],
      ["074", undefined],
      ["74abc", undefined],
      ["7.4", undefined],
      ["", undefined],
      ["-1", undefined],
      ["0", undefined],
      [" 74", undefined],
      ["9007199254740993", undefined],
      [null, undefined],
      [{ id: 74 }, undefined],
    ];
    for (const [value, expected] of cases) expect(parseGithubId(value)).toBe(expected);
  });
  test("verifies a documentation-shaped token with matching string repository IDs", async () => {
    const result = await verifyGithubOidcToken(await token(), {
      ...options,
      expected: { owner: "octo-org", repo: "octo-repo", ownerId: 65, repoId: 74 },
    });
    expect(result.repository_id).toBe("74");
  });
  test("rejects a documentation-shaped token with a different expected repository ID", async () => {
    await rejectsReason(await token(), "wrong_repository_id", {
      ...options,
      expected: { owner: "octo-org", repo: "octo-repo", repoId: 75 },
    });
  });
  test("accepts documentation-shaped repository names with different casing", async () => {
    const result = await verifyGithubOidcToken(await token(), {
      ...options,
      expected: { owner: "OCTO-ORG", repo: "OCTO-REPO" },
    });
    expect(result.repository).toBe("octo-org/octo-repo");
  });
  test("preserves the nonnumeric example run ID, empty refs, and extra claims", async () => {
    const result = await verifyGithubOidcToken(await token(), options);
    expect(result.run_id).toBe("example-run-id");
    expect(result.head_ref).toBe("");
    expect(result.base_ref).toBe("");
    expect(result.jti).toBe("example-id");
    expect(result.runner_environment).toBe("github-hosted");
    expect(result.repository_visibility).toBe("private");
  });
  test("produces every documented OIDC failure reason", async () => {
    const valid = () => token();
    const cases: Array<[OidcFailureReason, string, () => Promise<[string, OidcOptions]>]> = [
      ["token_too_large", "rejects an oversized token", async () => ["x".repeat(16_385), options]],
      ["malformed_token", "rejects a truncated token", async () => ["one.two", options]],
      [
        "invalid_header",
        "rejects an invalid JWT header",
        async () => [
          `${b64(new TextEncoder().encode("{}"))}.${b64(new TextEncoder().encode(JSON.stringify(claims)))}.AA`,
          options,
        ],
      ],
      [
        "unsupported_algorithm",
        "rejects alg none before looking up a key",
        async () => [
          await token(claims, { alg: "none", kid: "example-key-id", typ: "JWT" }),
          options,
        ],
      ],
      [
        "invalid_type",
        "rejects a non-JWT typ header",
        async () => [
          await token(claims, { alg: "RS256", kid: "example-key-id", typ: "other" }),
          options,
        ],
      ],
      [
        "jwks_unavailable",
        "rejects an unavailable JWKS endpoint",
        async () => [
          await valid(),
          {
            ...options,
            jwks: async () => {
              throw new Error("offline");
            },
          },
        ],
      ],
      [
        "jwks_invalid",
        "rejects an invalid JWKS document",
        async () => [
          await valid(),
          {
            ...options,
            jwks: createJwksSource(async () => Response.json({ keys: [{}] })),
          },
        ],
      ],
      [
        "unknown_key",
        "rejects an unknown kid after one JWKS refresh",
        async () => [
          await token(claims, { alg: "RS256", kid: "unknown", typ: "JWT" }),
          { ...options, jwks: async () => ({ keys: [(await testKeys()).publicKey] }) },
        ],
      ],
      [
        "invalid_signature",
        "rejects a payload tampered after signing",
        async () => {
          const value = await valid();
          const pieces = value.split(".");
          pieces[1] = b64(
            new TextEncoder().encode(JSON.stringify({ ...claims, repository: "octo-org/other" })),
          );
          return [pieces.join("."), options];
        },
      ],
      [
        "invalid_claims",
        "rejects a token with no exp claim",
        async () => {
          const { exp: _exp, ...payload } = claims;
          return [await token(payload), options];
        },
      ],
      [
        "wrong_issuer",
        "rejects a wrong issuer",
        async () => [await token({ ...claims, iss: "https://evil.test" }), options],
      ],
      [
        "wrong_audience",
        "rejects a wrong audience",
        async () => [await token({ ...claims, aud: "other" }), options],
      ],
      [
        "expired",
        "rejects an expired token",
        async () => [await token({ ...claims, exp: fixedNow }), options],
      ],
      [
        "not_yet_valid",
        "rejects a token that is not yet valid",
        async () => [await token({ ...claims, nbf: fixedNow + 10 }), options],
      ],
      [
        "wrong_owner",
        "rejects the right repository name under the wrong owner",
        async () => [
          await token({
            ...claims,
            repository: "attacker/octo-repo",
            repository_owner: "attacker",
          }),
          options,
        ],
      ],
      [
        "wrong_repository",
        "rejects a token from the wrong repository",
        async () => [await valid(), { ...options, expected: { owner: "octo-org", repo: "other" } }],
      ],
      [
        "wrong_owner_id",
        "rejects a different owner id",
        async () => [
          await valid(),
          { ...options, expected: { owner: "octo-org", repo: "octo-repo", ownerId: 99 } },
        ],
      ],
      [
        "wrong_repository_id",
        "rejects a recreated repository with the same name but a different id",
        async () => [
          await valid(),
          { ...options, expected: { owner: "octo-org", repo: "octo-repo", repoId: 99 } },
        ],
      ],
      [
        "wrong_ref",
        "rejects a token from the wrong ref",
        async () => [
          await valid(),
          {
            ...options,
            expected: { owner: "octo-org", repo: "octo-repo", refs: ["refs/heads/release"] },
          },
        ],
      ],
      [
        "wrong_environment",
        "rejects an unapproved environment",
        async () => [
          await valid(),
          {
            ...options,
            expected: { owner: "octo-org", repo: "octo-repo", environments: ["production"] },
          },
        ],
      ],
      [
        "invalid_expected_identity",
        "rejects a verifier call with an incomplete expected identity",
        async () => [await valid(), { ...options, expected: undefined } as never],
      ],
    ];
    for (const [reason, _caseName, prepare] of cases) {
      const [value, testOptions] = await prepare();
      await rejectsReason(value, reason, testOptions);
    }
    expect(new Set(cases.map(([reason]) => reason)).size).toBe(cases.length);
  });
  test("rejects alg none before looking up a key", async () => {
    await rejectsReason(
      await token(claims, { alg: "none", kid: "example-key-id", typ: "JWT" }),
      "unsupported_algorithm",
      {
        ...options,
        jwks: async () => {
          throw new Error("key lookup must not happen");
        },
      },
    );
  });
  test("rejects HS256 signed with the public key as HMAC secret", async () => {
    const pub = new TextEncoder().encode(JSON.stringify((await testKeys()).publicKey));
    const hmac = await crypto.subtle.importKey(
      "raw",
      pub,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const h = b64(
      new TextEncoder().encode(JSON.stringify({ alg: "HS256", kid: "example-key-id", typ: "JWT" })),
    );
    const p = b64(new TextEncoder().encode(JSON.stringify(claims)));
    const body = `${h}.${p}`;
    const s = b64(
      new Uint8Array(await crypto.subtle.sign("HMAC", hmac, new TextEncoder().encode(body))),
    );
    await rejectsReason(`${body}.${s}`, "unsupported_algorithm");
  });
  test("rejects a wrong audience", async () => {
    await rejectsReason(await token({ ...claims, aud: "other" }), "wrong_audience");
  });
  test("rejects a payload whose audience array does not contain ours", async () => {
    await rejectsReason(await token({ ...claims, aud: ["other", "also-other"] }), "wrong_audience");
  });
  test("accepts an audience array containing the exact expected audience", async () => {
    expect(
      (
        await verifyGithubOidcToken(
          await token({ ...claims, aud: ["other", "api.ezzo.test"] }),
          options,
        )
      ).repository,
    ).toBe("octo-org/octo-repo");
  });
  test("rejects a wrong issuer", async () => {
    await rejectsReason(await token({ ...claims, iss: "https://evil.test" }), "wrong_issuer");
  });
  test("rejects an expired token", async () => {
    await rejectsReason(await token({ ...claims, exp: fixedNow }), "expired");
  });
  test("rejects a token that is not yet valid", async () => {
    await rejectsReason(await token({ ...claims, nbf: fixedNow + 10 }), "not_yet_valid");
  });
  test("rejects a token with no exp claim", async () => {
    const { exp: _exp, ...withoutExpiry } = claims;
    await rejectsReason(await token(withoutExpiry), "invalid_claims");
  });
  test("rejects a payload tampered after signing", async () => {
    const signed = await token();
    const pieces = signed.split(".");
    pieces[1] = b64(
      new TextEncoder().encode(JSON.stringify({ ...claims, repository: "octo-org/evil" })),
    );
    await rejectsReason(pieces.join("."), "invalid_signature");
  });
  test("rejects a token with a valid signature from a different issuer key but the right kid", async () => {
    const second = await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    );
    await rejectsReason(
      await token(claims, { alg: "RS256", kid: "example-key-id", typ: "JWT" }, second.privateKey),
      "invalid_signature",
    );
  });
  test("rejects an unknown kid after one JWKS refresh", async () => {
    let calls = 0;
    const jwks = async () => {
      calls += 1;
      return { keys: [(await testKeys()).publicKey] };
    };
    await rejectsReason(
      await token(claims, { alg: "RS256", kid: "unknown", typ: "JWT" }),
      "unknown_key",
      {
        ...options,
        jwks,
      },
    );
    expect(calls).toBe(2);
  });
  test("rejects a token from the wrong repository", async () => {
    await rejectsReason(await token(), "wrong_repository", {
      ...options,
      expected: { owner: "octo-org", repo: "octo-repo2" },
    });
  });
  test("rejects the right repository name under the wrong owner", async () => {
    await rejectsReason(
      await token({ ...claims, repository: "attacker/octo-repo", repository_owner: "attacker" }),
      "wrong_owner",
    );
  });
  test("rejects a recreated repository with the same name but a different id", async () => {
    await rejectsReason(await token(), "wrong_repository_id", {
      ...options,
      expected: { owner: "octo-org", repo: "octo-repo", ownerId: 65, repoId: 99 },
    });
  });
  test("matches repository and owner names without regard to case", async () => {
    const result = await verifyGithubOidcToken(
      await token({ ...claims, repository: "OcTo-OrG/OcTo-RePo", repository_owner: "OcTo-OrG" }),
      options,
    );
    expect(result.repository).toBe("OcTo-OrG/OcTo-RePo");
  });
  test("rejects an unparseable repository ID when an ID is expected", async () => {
    await rejectsReason(await token({ ...claims, repository_id: "074" }), "wrong_repository_id", {
      ...options,
      expected: { owner: "octo-org", repo: "octo-repo", repoId: 74 },
    });
  });
  test("rejects a token from the wrong ref", async () => {
    await rejectsReason(await token(), "wrong_ref", {
      ...options,
      expected: { owner: "octo-org", repo: "octo-repo", refs: ["refs/heads/release"] },
    });
  });
  test("rejects an alg header with duplicate-looking casing", async () => {
    for (const casing of ["rs256", "Rs256"]) {
      await rejectsReason(
        await token(claims, { alg: casing, Alg: "RS256", kid: "example-key-id", typ: "JWT" }),
        "unsupported_algorithm",
      );
    }
  });
  test("rejects a truncated token", async () => {
    await rejectsReason("a.b", "malformed_token");
  });
  test("rejects a token with extra segments", async () => {
    await rejectsReason("a.b.c.d", "malformed_token");
  });
  test("rejects an oversized token", async () => {
    await rejectsReason("x".repeat(16_385), "token_too_large");
  });
  test("no expected identity is a type error", async () => {
    // @ts-expect-error The security API requires an owner and repository identity.
    const unsafeCall = verifyGithubOidcToken(await token(), {
      audience: "api.ezzo.test",
      jwks: options.jwks,
    });
    await expect(unsafeCall).rejects.toMatchObject({ reason: "invalid_expected_identity" });
  });
  test("rejects a repository name without a required owner", async () => {
    const unsafeCall = verifyGithubOidcToken(
      await token({ ...claims, repository: "attacker/ezzo-app", repository_owner: "attacker" }),
      {
        audience: "api.ezzo.test",
        jwks: options.jwks,
        now: options.now,
        // @ts-expect-error A repository name without its owner is not a complete identity.
        expected: { repo: "ezzo-app" },
      },
    );
    await expect(unsafeCall).rejects.toThrow();
  });
  test("times out a stalled JWKS fetch after the configured bound", {
    timeout: 7_000,
  }, async () => {
    const source = createJwksSource(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(new DOMException("Aborted", "AbortError")),
            { once: true },
          );
        }),
    );
    await rejectsReason(await token(), "jwks_unavailable", { ...options, jwks: source });
  });
  test("parses legacy and immutable subjects without broadening repository identity", () => {
    expect(parseSubject("repo:team@7/project@9:ref:refs/heads/main")?.repoId).toBe(9);
    expect(parseSubject("repo:team/project:pull_request")?.context.kind).toBe("pull_request");
    expect(parseSubject("repo:team/project:environment:prod")?.context).toEqual({
      kind: "environment",
      environment: "prod",
    });
    expect(parseSubject(claims.sub)).toMatchObject({
      owner: "octo-org",
      repo: "octo-repo",
      context: { kind: "environment", environment: "prod" },
    });
    expect(parseSubject("repo:octo-org@65/octo-repo@74:environment:prod")).toMatchObject({
      owner: "octo-org",
      repo: "octo-repo",
      ownerId: 65,
      repoId: 74,
      context: { kind: "environment", environment: "prod" },
    });
  });
});

describe("AWS role policy generation", () => {
  test("pins exact immutable subjects and conditionally creates the provider", () => {
    const template = oidcRoleTemplate({
      owner: "team",
      repo: "app",
      ownerId: 7,
      repoId: 9,
      subjectFormat: "immutable",
      allow: [{ branch: "main" }, { environment: "production" }, { pullRequests: true }],
      roleName: "ezzo-deploy",
      managedPolicyArns: [],
      maxSessionSeconds: 3600,
      createOidcProvider: false,
    });
    const rendered = JSON.stringify(template);
    expect(rendered).toContain("repo:team@7/app@9:ref:refs/heads/main");
    expect(rendered).not.toContain("StringLike");
    expect(rendered).toContain("CreateProviderCondition");
    expect(template).toHaveProperty(
      "Rules.ExistingProviderRequiredWhenReusing.Assertions.0.AssertDescription",
    );
    expect(rendered).not.toContain("repo:team/app2");
  });
  test("rejects malformed or empty trust rules", () => {
    expect(() =>
      oidcRoleTemplate({
        owner: "team",
        repo: "app",
        subjectFormat: "legacy",
        allow: [],
        roleName: "role",
        managedPolicyArns: [],
        maxSessionSeconds: 1000,
        createOidcProvider: true,
      }),
    ).toThrow();
  });
});

describe("Actions runner token request", () => {
  test("requests and verifies a token through a fake local endpoint without exposing its bearer token", async () => {
    const signedToken = await token();
    const requestSecret = "LOCAL_FAKE_REQUEST_SECRET";
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        expect(request.headers.get("authorization")).toBe(`Bearer ${requestSecret}`);
        expect(new URL(request.url).searchParams.get("audience")).toBe("api.ezzo.test");
        return Response.json({ value: signedToken });
      },
    });
    try {
      const value = await requestActionsToken({
        requestUrl: `${server.url}token`,
        requestToken: requestSecret,
        audience: "api.ezzo.test",
      });
      const verified = await verifyGithubOidcToken(value, {
        ...options,
        expected: { owner: "octo-org", repo: "octo-repo", ownerId: 65, repoId: 74 },
      });
      expect(verified.repository).toBe("octo-org/octo-repo");
      expect(JSON.stringify(verified)).not.toContain(requestSecret);
    } finally {
      server.stop(true);
    }
  });
});

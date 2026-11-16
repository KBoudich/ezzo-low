import { describe, expect, test } from "bun:test";
import { requestActionsToken } from "../scripts/verify-oidc";
import {
  type OidcOptions,
  OidcVerificationError,
  parseSubject,
  verifyGithubOidcToken,
} from "../src/oidc";
import { oidcRoleTemplate } from "../src/role-template";
import { parseWebhookEvent, verifyWebhookSignature } from "../src/webhook";

const fixedNow = 1_800_000_000;
const claims = {
  iss: "https://token.actions.githubusercontent.com",
  aud: "api.ezzo.test",
  sub: "repo:acme/app:ref:refs/heads/main",
  exp: fixedNow + 60,
  iat: fixedNow,
  repository: "acme/app",
  repository_owner: "acme",
  repository_id: 22,
  repository_owner_id: 11,
  ref: "refs/heads/main",
  sha: "abc",
  run_id: 4,
  run_attempt: 1,
  event_name: "push",
  actor: "alice",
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
        kid: "key-1",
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
  header: Record<string, unknown> = { alg: "RS256", kid: "key-1", typ: "JWT" },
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
  now: () => fixedNow * 1000,
  jwks: async () => ({ keys: [(await testKeys()).publicKey] }),
};
async function rejectsReason(value: string, reason: string, opts = options): Promise<void> {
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
  test("rejects alg none before looking up a key", async () => {
    await rejectsReason(
      await token(claims, { alg: "none", kid: "key-1", typ: "JWT" }),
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
      new TextEncoder().encode(JSON.stringify({ alg: "HS256", kid: "key-1", typ: "JWT" })),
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
  test("accepts an audience array containing the exact expected audience", async () => {
    expect(
      (
        await verifyGithubOidcToken(
          await token({ ...claims, aud: ["other", "api.ezzo.test"] }),
          options,
        )
      ).repository,
    ).toBe("acme/app");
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
  test("rejects a payload tampered after signing", async () => {
    const signed = await token();
    const pieces = signed.split(".");
    pieces[1] = b64(
      new TextEncoder().encode(JSON.stringify({ ...claims, repository: "acme/evil" })),
    );
    await rejectsReason(pieces.join("."), "invalid_signature");
  });
  test("rejects a signature from a different key with the same kid", async () => {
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
      await token(claims, { alg: "RS256", kid: "key-1", typ: "JWT" }, second.privateKey),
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
      expected: { owner: "acme", repo: "app2" },
    });
  });
  test("rejects a token from the wrong ref", async () => {
    await rejectsReason(await token(), "wrong_ref", {
      ...options,
      expected: { refs: ["refs/heads/release"] },
    });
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
  test("parses legacy and immutable subjects without broadening repository identity", () => {
    expect(parseSubject("repo:team@7/project@9:ref:refs/heads/main")?.repoId).toBe(9);
    expect(parseSubject("repo:team/project:pull_request")?.context.kind).toBe("pull_request");
    expect(parseSubject("repo:team/project:environment:prod")?.context).toEqual({
      kind: "environment",
      environment: "prod",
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
      const verified = await verifyGithubOidcToken(value, options);
      expect(verified.repository).toBe("acme/app");
      expect(JSON.stringify(verified)).not.toContain(requestSecret);
    } finally {
      server.stop(true);
    }
  });
});

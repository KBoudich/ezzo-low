import { expect, test } from "bun:test";
import { verifyGithubOidcToken } from "../src";

const b64 = (b: ArrayBuffer | string) => {
  const bytes = typeof b === "string" ? new TextEncoder().encode(b) : new Uint8Array(b);
  let s = "";
  for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
async function mint(claims: Record<string, unknown>) {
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
  const jwk = {
    ...(await crypto.subtle.exportKey("jwk", pair.publicKey)),
    kid: "k1",
    alg: "RS256",
    use: "sig",
  } as never;
  const head = b64(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "k1" }));
  const body = b64(
    JSON.stringify({
      iss: "https://token.actions.githubusercontent.com",
      aud: "https://api.ezzo.test",
      exp: Math.floor(Date.now() / 1000) + 300,
      iat: Math.floor(Date.now() / 1000),
      ...claims,
    }),
  );
  const sig = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    pair.privateKey,
    new TextEncoder().encode(`${head}.${body}`),
  );
  return { token: `${head}.${body}.${b64(sig)}`, jwks: async () => ({ keys: [jwk] }) };
}
const attacker = {
  sub: "repo:attacker/ezzo-app:ref:refs/heads/main",
  repository: "attacker/ezzo-app",
  repository_owner: "attacker",
  repository_id: 999,
  repository_owner_id: 888,
  ref: "refs/heads/main",
};

// Adapt the call shape to the new required `expected` once you have changed the API (see the review).
test("PROBE 1: a wrong owner with the right repository name is rejected", async () => {
  const { token, jwks } = await mint(attacker);
  await expect(
    verifyGithubOidcToken(token, {
      audience: "https://api.ezzo.test",
      jwks,
      expected: { owner: "ezzo", repo: "ezzo-app" },
    }),
  ).rejects.toThrow();
});
test("PROBE 2: omitting the expected identity is a type error and cannot accept a token", async () => {
  const { token, jwks } = await mint(attacker);
  // @ts-expect-error Expected repository identity is mandatory.
  const unsafeCall = verifyGithubOidcToken(token, { audience: "https://api.ezzo.test", jwks });
  await expect(unsafeCall).rejects.toThrow();
});

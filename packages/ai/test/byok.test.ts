import { describe, expect, test } from "bun:test";
import {
  buildHttpOnlyCookie,
  buildOpenRouterAuthUrl,
  decryptAiKeyPayload,
  encryptAiKeyPayload,
  formatKeyHint,
  generatePkcePair,
  parseCookieHeader,
  sanitizeUpstreamBaseUrl,
} from "../src/byok";

describe("BYOK AES-256-GCM HttpOnly cookie & OpenRouter PKCE helpers", () => {
  const secret = "test-worker-secret-32-bytes-minimum-key";

  test("encrypts and decrypts AI key payloads and rejects tampering or wrong secrets", async () => {
    const encrypted = await encryptAiKeyPayload(
      {
        apiKey: "sk-or-v1-secret-test-key-1234",
        baseUrl: "https://openrouter.ai/api/v1",
        source: "oauth",
      },
      secret,
    );
    expect(encrypted.startsWith("v1.")).toBe(true);
    expect(encrypted).not.toContain("sk-or-v1");

    const decrypted = await decryptAiKeyPayload(encrypted, secret);
    expect(decrypted).toEqual({
      apiKey: "sk-or-v1-secret-test-key-1234",
      baseUrl: "https://openrouter.ai/api/v1",
      source: "oauth",
    });

    // Wrong secret fails cleanly
    expect(await decryptAiKeyPayload(encrypted, "different-secret")).toBeNull();
    // Tampered ciphertext fails authentication tag check
    const tampered = `${encrypted.slice(0, -2)}AA`;
    expect(await decryptAiKeyPayload(tampered, secret)).toBeNull();
  });

  test("generates PKCE S256 pair and builds OpenRouter authorization URL", async () => {
    const pair = await generatePkcePair();
    expect(pair.verifier.length).toBeGreaterThanOrEqual(40);
    expect(pair.challenge.length).toBeGreaterThanOrEqual(40);
    expect(pair.challenge).not.toBe(pair.verifier);

    const authUrl = new URL(
      buildOpenRouterAuthUrl(
        "https://low-staging-api.ezzo.app/rpc/ai/oauth/openrouter/callback",
        pair.challenge,
      ),
    );
    expect(authUrl.origin).toBe("https://openrouter.ai");
    expect(authUrl.pathname).toBe("/auth");
    expect(authUrl.searchParams.get("code_challenge")).toBe(pair.challenge);
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
  });

  test("enforces HttpOnly cookie flags, key masking, and SSRF protection", () => {
    const cookie = buildHttpOnlyCookie("ezzo_ai_key", "v1.abc.def", {
      maxAge: 86400,
      secure: true,
      sameSite: "None",
    });
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=None");
    expect(parseCookieHeader(`foo=1; ezzo_ai_key=v1.abc.def; bar=2`, "ezzo_ai_key")).toBe(
      "v1.abc.def",
    );
    expect(formatKeyHint("sk-or-v1-abcdefghij1234")).toBe("sk-or-…1234");

    expect(
      sanitizeUpstreamBaseUrl("https://openrouter.ai/api/v1/", { allowLocalhost: false }),
    ).toBe("https://openrouter.ai/api/v1");
    expect(() =>
      sanitizeUpstreamBaseUrl("http://169.254.169.254/latest", { allowLocalhost: false }),
    ).toThrow();
    expect(() =>
      sanitizeUpstreamBaseUrl("http://localhost:11434/v1", { allowLocalhost: false }),
    ).toThrow();
    expect(sanitizeUpstreamBaseUrl("http://localhost:11434/v1", { allowLocalhost: true })).toBe(
      "http://localhost:11434/v1",
    );
  });
});

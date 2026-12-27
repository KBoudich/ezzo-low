import { describe, expect, test } from "bun:test";
import { sealGitHubSecret } from "../src/sealSecret";

describe("sealGitHubSecret (browser-side NaCl Curve25519 sealed box)", () => {
  test("produces base64 ciphertext larger than plaintext and never exposes plaintext bytes", () => {
    // 32-byte deterministic Curve25519 test public key
    const pubKey = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
    const token = "cfat_super_secret_token_1234567890abcdef";
    const sealed = sealGitHubSecret(token, pubKey);
    expect(sealed).not.toContain("cfat_");
    expect(sealed).not.toContain("secret");
    // Sealed box overhead is 48 bytes (32-byte ephemeral pubkey + 16-byte MAC)
    const decodedLen = atob(sealed).length;
    expect(decodedLen).toBe(new TextEncoder().encode(token).length + 48);
  });
});

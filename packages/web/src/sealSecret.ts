// @ts-expect-error tweetsodium ships untyped CJS/ESM exports
import { seal } from "tweetsodium";

function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary);
}

/**
 * Encrypts a secret value strictly in the browser using GitHub's repository Curve25519 public key
 * (NaCl crypto_box_seal). Only GitHub Actions can decrypt the resulting base64 ciphertext —
 * Ezzo servers never see the plaintext secret.
 */
export function sealGitHubSecret(plaintext: string, base64PublicKey: string): string {
  const messageBytes = new TextEncoder().encode(plaintext);
  const keyBytes = fromBase64(base64PublicKey);
  const sealed = seal(messageBytes, keyBytes) as Uint8Array;
  return toBase64(sealed);
}

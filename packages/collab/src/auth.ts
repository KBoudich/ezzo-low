/**
 * WebCrypto Ed25519 JWT signing & verification for `ProjectRoom` access tokens.
 * Uses only standard `crypto.subtle` so it runs identically in Bun, browsers, and Cloudflare Workers.
 */

export type RoomRole = "editor" | "viewer";

export interface RoomTokenPayload {
  /** User ID */
  sub: string;
  /** Display name */
  name: string;
  /** Optional cursor/badge color */
  color?: string;
  /** Optional organization ID */
  orgId?: string;
  /** Authorized room / stack / proposal ID */
  roomId: string;
  /** Editing permission inside the room */
  role: RoomRole;
  /** Expiration timestamp in Unix seconds */
  exp: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(input: string): Uint8Array<ArrayBuffer> {
  const padded =
    input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const buffer = new ArrayBuffer(binary.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export async function generateRoomSigningKeyPair(): Promise<{
  publicKey: CryptoKey;
  privateKey: CryptoKey;
  publicKeyBase64Url: string;
  privateKeyBase64Url: string;
}> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  return {
    publicKey: pair.publicKey,
    privateKey: pair.privateKey,
    publicKeyBase64Url: toBase64Url(spki),
    privateKeyBase64Url: toBase64Url(pkcs8),
  };
}

export async function importRoomPublicKey(spkiBase64Url: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("spki", fromBase64Url(spkiBase64Url), { name: "Ed25519" }, true, [
    "verify",
  ]);
}

export async function importRoomPrivateKey(pkcs8Base64Url: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "pkcs8",
    fromBase64Url(pkcs8Base64Url),
    { name: "Ed25519" },
    true,
    ["sign"],
  );
}

export async function signRoomToken(
  payload: RoomTokenPayload,
  privateKey: CryptoKey,
): Promise<string> {
  const header = toBase64Url(encoder.encode(JSON.stringify({ alg: "EdDSA", typ: "JWT" })));
  const body = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const signingInput = encoder.encode(`${header}.${body}`);
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: "Ed25519" }, privateKey, signingInput),
  );
  return `${header}.${body}.${toBase64Url(sig)}`;
}

export async function verifyRoomToken(
  token: string,
  publicKey: CryptoKey,
  expectedRoomId?: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<RoomTokenPayload | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [headerB64, bodyB64, sigB64] = parts as [string, string, string];
  try {
    const header = JSON.parse(decoder.decode(fromBase64Url(headerB64))) as { alg?: string };
    if (header.alg !== "EdDSA") return null;

    const sig = fromBase64Url(sigB64);
    const signingInput = encoder.encode(`${headerB64}.${bodyB64}`);
    const valid = await crypto.subtle.verify({ name: "Ed25519" }, publicKey, sig, signingInput);
    if (!valid) return null;

    const payload = JSON.parse(decoder.decode(fromBase64Url(bodyB64))) as Partial<RoomTokenPayload>;
    if (
      typeof payload.sub !== "string" ||
      typeof payload.name !== "string" ||
      typeof payload.roomId !== "string" ||
      (payload.role !== "editor" && payload.role !== "viewer") ||
      typeof payload.exp !== "number"
    ) {
      return null;
    }
    if (payload.exp <= nowSec) return null;
    if (expectedRoomId !== undefined && payload.roomId !== expectedRoomId) return null;

    return payload as RoomTokenPayload;
  } catch {
    return null;
  }
}

/**
 * Generates an Ed25519 Room JWT keypair plus random secrets for `ee/control-plane`.
 * Usage: `bun scripts/keygen-room-jwt.ts`
 */
import { generateRoomSigningKeyPair } from "../packages/collab/src/auth";

function randomHex(bytes = 32): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

const pair = await generateRoomSigningKeyPair();

console.log("# Paste these into `wrangler secret put <NAME>` inside ee/control-plane:");
console.log(`ROOM_JWT_PRIVATE_KEY=${pair.privateKeyBase64Url}`);
console.log(`ROOM_JWT_PUBLIC_KEY=${pair.publicKeyBase64Url}`);
console.log(`BETTER_AUTH_SECRET=${randomHex(32)}`);
console.log(`INTERNAL_API_SECRET=${randomHex(24)}`);

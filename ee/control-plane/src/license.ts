/**
 * Offline Ed25519 Enterprise / SaaS License Verification for `ee/control-plane`.
 *
 * Format: compact JWS `<base64url(header)>.<base64url(payload)>.<base64url(ed25519-sig)>`
 * Zero external dependencies — runs natively on Cloudflare Workers WebCrypto and Bun.
 */
import { z } from "zod";

export const EnterpriseLicenseClaims = z.object({
  iss: z.literal("ezzo-cloud"),
  /** Customer/organization name or `"ezzo-cloud-saas"` for first-party hosted SaaS. */
  sub: z.string().min(1),
  tier: z.enum(["team", "enterprise", "saas"]),
  maxSeats: z.number().int().positive(),
  features: z.array(z.string()).default(["*"]),
  iat: z.number().int().positive(),
  exp: z.number().int().positive(),
});

export type EnterpriseLicenseClaims = z.infer<typeof EnterpriseLicenseClaims>;

export type LicenseVerificationResult =
  | { ok: true; claims: EnterpriseLicenseClaims }
  | { ok: false; reason: string };

function b64urlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function b64urlDecode(str: string): Uint8Array<ArrayBuffer> {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (str.length % 4)) % 4);
  const binary = atob(padded);
  const buf = new ArrayBuffer(binary.length);
  const out = new Uint8Array(buf);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export async function generateLicenseKeyPair(): Promise<{
  publicKeyB64: string;
  privateKeyB64: string;
}> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const pub = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
  const priv = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  return {
    publicKeyB64: b64urlEncode(pub),
    privateKeyB64: b64urlEncode(priv),
  };
}

export async function signEnterpriseLicense(
  claims: EnterpriseLicenseClaims,
  privateKeyB64: string,
): Promise<string> {
  const validated = EnterpriseLicenseClaims.parse(claims);
  const header = b64urlEncode(
    new TextEncoder().encode(JSON.stringify({ alg: "EdDSA", typ: "JWT" })),
  );
  const payload = b64urlEncode(new TextEncoder().encode(JSON.stringify(validated)));
  const signingInput = new TextEncoder().encode(`${header}.${payload}`);

  const key = await crypto.subtle.importKey(
    "pkcs8",
    b64urlDecode(privateKeyB64),
    { name: "Ed25519" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("Ed25519", key, signingInput));
  return `${header}.${payload}.${b64urlEncode(sig)}`;
}

export async function verifyEnterpriseLicense(
  token: string | undefined,
  publicKeyB64: string | undefined,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<LicenseVerificationResult> {
  if (!token?.trim()) {
    return {
      ok: false,
      reason: "Missing EZZO_ENTERPRISE_LICENSE. See ee/LICENSE.md for production licensing.",
    };
  }
  if (!publicKeyB64?.trim()) {
    return {
      ok: false,
      reason: "Missing EZZO_LICENSE_PUBLIC_KEY verifier key.",
    };
  }

  const parts = token.trim().split(".");
  if (parts.length !== 3) {
    return { ok: false, reason: "Malformed EZZO_ENTERPRISE_LICENSE token." };
  }
  const [headerPart, payloadPart, sigPart] = parts as [string, string, string];

  try {
    const pubKey = await crypto.subtle.importKey(
      "spki",
      b64urlDecode(publicKeyB64.trim()),
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    const signingInput = new TextEncoder().encode(`${headerPart}.${payloadPart}`);
    const validSig = await crypto.subtle.verify(
      "Ed25519",
      pubKey,
      b64urlDecode(sigPart),
      signingInput,
    );
    if (!validSig) {
      return { ok: false, reason: "Invalid EZZO_ENTERPRISE_LICENSE signature." };
    }

    const rawJson = JSON.parse(new TextDecoder().decode(b64urlDecode(payloadPart)));
    const parsed = EnterpriseLicenseClaims.safeParse(rawJson);
    if (!parsed.success) {
      return { ok: false, reason: "Invalid EZZO_ENTERPRISE_LICENSE claims." };
    }
    if (parsed.data.exp <= nowSeconds) {
      return { ok: false, reason: "EZZO_ENTERPRISE_LICENSE has expired." };
    }
    return { ok: true, claims: parsed.data };
  } catch {
    return { ok: false, reason: "Failed to verify EZZO_ENTERPRISE_LICENSE." };
  }
}

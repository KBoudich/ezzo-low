import type { paths } from "@octokit/openapi-types";
import { z } from "zod";

const encoder = new TextEncoder();
const TOKEN_REFRESH_WINDOW_SECONDS = 5 * 60;
const JWT_LIFETIME_SECONDS = 9 * 60; // Leave clock-skew margin below GitHub's ten-minute maximum.

/** Inputs for a signed GitHub App JWT; malformed or unsupported PEM keys make createAppJwt reject. */
export type AppJwtOptions = { appId: string | number; privateKeyPem: string; now?: number };

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function decodePem(pem: string): Uint8Array {
  const body = pem.replace(/-----BEGIN [^-]+-----|-----END [^-]+-----/g, "").replace(/\s/g, "");
  return Uint8Array.from(atob(body), (character) => character.charCodeAt(0));
}

function derLength(length: number): Uint8Array {
  if (length < 128) return Uint8Array.of(length);
  const bytes: number[] = [];
  for (let remaining = length; remaining > 0; remaining >>>= 8) bytes.unshift(remaining & 255);
  return Uint8Array.of(128 | bytes.length, ...bytes);
}

function der(tag: number, content: Uint8Array): Uint8Array {
  return Uint8Array.of(tag, ...derLength(content.length), ...content);
}

function pkcs1ToPkcs8(pkcs1: Uint8Array): Uint8Array {
  // RFC 5208 PrivateKeyInfo wraps PKCS#1 RSA bytes with rsaEncryption OID and NULL parameters.
  const algorithm = Uint8Array.of(
    0x30,
    0x0d,
    0x06,
    0x09,
    0x2a,
    0x86,
    0x48,
    0x86,
    0xf7,
    0x0d,
    0x01,
    0x01,
    0x01,
    0x05,
    0x00,
  );
  const version = Uint8Array.of(0x02, 0x01, 0x00);
  return der(0x30, new Uint8Array([...version, ...algorithm, ...der(0x04, pkcs1)]));
}

/** Creates and returns a signed RS256 JWT for GitHub App authentication; rejects malformed or unsupported PEM keys. */
export async function createAppJwt(options: AppJwtOptions): Promise<string> {
  const now = Math.floor((options.now ?? Date.now()) / 1000);
  const keyBytes = decodePem(options.privateKeyPem);
  const isPkcs1 = options.privateKeyPem.includes("BEGIN RSA PRIVATE KEY");
  const pkcs8 = isPkcs1 ? pkcs1ToPkcs8(keyBytes) : keyBytes;
  const keyBuffer = Uint8Array.from(pkcs8).buffer;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    keyBuffer,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const header = base64Url(encoder.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const claims = base64Url(
    encoder.encode(
      JSON.stringify({
        iat: now - 60,
        exp: now + JWT_LIFETIME_SECONDS,
        iss: String(options.appId),
      }),
    ),
  );
  const input = `${header}.${claims}`;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    Uint8Array.from(encoder.encode(input)).buffer,
  );
  return `${input}.${base64Url(new Uint8Array(signature))}`;
}

/** Options for the installation token provider; bad HTTP responses or malformed token bodies make getToken reject. */
export type InstallationTokenOptions = Omit<AppJwtOptions, "now"> & {
  installationId: number;
  baseUrl?: string;
  userAgent?: string;
  fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  now?: () => number;
};
const installationTokenSchema = z.object({ token: z.string(), expires_at: z.string().datetime() });
type TokenMethod = Extract<
  keyof paths["/app/installations/{installation_id}/access_tokens"],
  "post"
>;

function installationTokenEndpoint(
  method: TokenMethod,
  path: "/app/installations/{installation_id}/access_tokens",
  baseUrl: string,
  installationId: number,
): { method: TokenMethod; url: URL } {
  return {
    method,
    url: new URL(
      path.replace(/^\/+/, "").replace("{installation_id}", String(installationId)),
      `${baseUrl}/`,
    ),
  };
}

/** Returns a single-flight token getter that refreshes with five minutes remaining; getToken rejects on HTTP or schema errors. */
export function createInstallationTokenProvider(options: InstallationTokenOptions): {
  getToken(): Promise<string>;
} {
  const request = options.fetch ?? fetch;
  const clock = options.now ?? Date.now;
  const baseUrl = (options.baseUrl ?? "https://api.github.com").replace(/\/+$/, "");
  let cached: { token: string; expiresAt: number } | null = null;
  let pending: Promise<string> | null = null;
  return {
    async getToken(): Promise<string> {
      if (cached && cached.expiresAt - Math.floor(clock() / 1000) >= TOKEN_REFRESH_WINDOW_SECONDS)
        return cached.token;
      if (pending) return pending;
      pending = (async () => {
        const jwt = await createAppJwt({
          appId: options.appId,
          privateKeyPem: options.privateKeyPem,
          now: clock(),
        });
        const endpoint = installationTokenEndpoint(
          "post",
          "/app/installations/{installation_id}/access_tokens",
          baseUrl,
          options.installationId,
        );
        const response = await request(endpoint.url, {
          method: endpoint.method,
          headers: {
            Accept: "application/vnd.github+json",
            Authorization: `Bearer ${jwt}`,
            "User-Agent": options.userAgent ?? "ezzo-low",
            // Keep this pinned; the coordinator verifies the selected version response header live.
            "X-GitHub-Api-Version": "2022-11-28",
          },
        });
        if (!response.ok)
          throw new Error(`Installation token request failed with status ${response.status}`);
        const parsed = installationTokenSchema.safeParse(await response.json());
        if (!parsed.success)
          throw new Error("GitHub returned an invalid installation token response");
        cached = { token: parsed.data.token, expiresAt: Date.parse(parsed.data.expires_at) / 1000 };
        return cached.token;
      })().finally(() => {
        pending = null;
      });
      return pending;
    },
  };
}

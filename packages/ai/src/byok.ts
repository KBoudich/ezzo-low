import { OPENROUTER } from "./model";

export const AI_KEY_COOKIE = "ezzo_ai_key";
export const AI_PKCE_COOKIE = "ezzo_ai_pkce";
/** Sentinel passed to the OpenAI-compatible SDK when the server proxy injects the real key from the HttpOnly cookie. */
export const AI_PROXY_SENTINEL_KEY = "ezzo-httponly-proxy";

export interface AiKeyPayload {
  apiKey: string;
  baseUrl?: string;
  source: "oauth" | "manual";
}

export interface AiKeyStatus {
  connected: boolean;
  source: "oauth" | "manual" | "env" | null;
  hint?: string;
  baseUrl?: string;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(str: string): Uint8Array<ArrayBuffer> {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (str.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function deriveAesKey(secret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    textEncoder.encode(`${secret}:ezzo-ai-byok-v1`),
  );
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

/** Encrypts a user's BYOK API key payload with AES-256-GCM for storage in an HttpOnly cookie. */
export async function encryptAiKeyPayload(payload: AiKeyPayload, secret: string): Promise<string> {
  const key = await deriveAesKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)));
  const plaintext = textEncoder.encode(JSON.stringify(payload));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext),
  );
  return `v1.${toBase64Url(iv)}.${toBase64Url(ciphertext)}`;
}

/** Decrypts and authenticates an AES-256-GCM HttpOnly cookie value. Returns null if invalid or tampered. */
export async function decryptAiKeyPayload(
  token: string | undefined,
  secret: string,
): Promise<AiKeyPayload | null> {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return null;
  try {
    const iv = fromBase64Url(parts[1]!);
    const ciphertext = fromBase64Url(parts[2]!);
    if (iv.byteLength !== 12 || ciphertext.byteLength < 16) return null;
    const key = await deriveAesKey(secret);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
    const parsed = JSON.parse(textDecoder.decode(plain)) as Partial<AiKeyPayload>;
    if (typeof parsed.apiKey !== "string" || parsed.apiKey.trim().length === 0) return null;
    return {
      apiKey: parsed.apiKey.trim(),
      ...(typeof parsed.baseUrl === "string" && parsed.baseUrl.trim()
        ? { baseUrl: parsed.baseUrl.trim() }
        : {}),
      source: parsed.source === "oauth" ? "oauth" : "manual",
    };
  } catch {
    return null;
  }
}

/** Generates a standards-compliant OAuth 2.0 PKCE (S256) verifier and challenge pair. */
export async function generatePkcePair(): Promise<{ verifier: string; challenge: string }> {
  const random = crypto.getRandomValues(new Uint8Array(32));
  const verifier = toBase64Url(random);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", textEncoder.encode(verifier)));
  return { verifier, challenge: toBase64Url(hash) };
}

/** Builds the OpenRouter OAuth PKCE authorization URL. */
export function buildOpenRouterAuthUrl(callbackUrl: string, codeChallenge: string): string {
  const url = new URL("https://openrouter.ai/auth");
  url.searchParams.set("callback_url", callbackUrl);
  url.searchParams.set("code_challenge", codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

/** Exchanges an OpenRouter PKCE authorization code + verifier for a user-controlled API key. */
export async function exchangeOpenRouterCode(
  code: string,
  codeVerifier: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const res = await fetchImpl("https://openrouter.ai/api/v1/auth/keys", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      code,
      code_verifier: codeVerifier,
      code_challenge_method: "S256",
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`OpenRouter OAuth exchange failed (${res.status}): ${text.slice(0, 200)}`);
  }
  const body = (await res.json()) as { key?: string };
  if (typeof body.key !== "string" || !body.key.trim()) {
    throw new Error("OpenRouter OAuth response did not include an API key");
  }
  return body.key.trim();
}

/** Formats a safe non-secret mask of an API key (e.g. `sk-or-…747`). */
export function formatKeyHint(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (trimmed.length <= 8) return "••••";
  return `${trimmed.slice(0, 6)}…${trimmed.slice(-4)}`;
}

/** Reads a single named cookie from a raw HTTP Cookie header. */
export function parseCookieHeader(
  header: string | null | undefined,
  name: string,
): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    if (part.slice(0, idx).trim() === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return undefined;
}

/** Builds an HttpOnly Set-Cookie header string. */
export function buildHttpOnlyCookie(
  name: string,
  value: string,
  opts: { maxAge: number; secure: boolean; sameSite: "None" | "Lax"; path?: string },
): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${opts.path ?? "/"}`,
    `Max-Age=${Math.max(0, Math.floor(opts.maxAge))}`,
    "HttpOnly",
    `SameSite=${opts.sameSite}`,
  ];
  if (opts.secure) parts.push("Secure");
  return parts.join("; ");
}

const PRIVATE_HOST_RE =
  /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0|\[?::1\]?|.*\.local$|.*\.internal$)/i;

/** Validates and normalizes an upstream OpenAI-compatible base URL with SSRF protection. */
export function sanitizeUpstreamBaseUrl(
  raw: string | undefined,
  opts: { allowLocalhost: boolean },
): string {
  const candidate = (raw ?? "").trim() || OPENROUTER;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error("Invalid AI endpoint URL");
  }
  const isLocal =
    parsed.hostname === "localhost" ||
    parsed.hostname === "127.0.0.1" ||
    parsed.hostname === "::1" ||
    parsed.hostname === "[::1]";
  if (
    parsed.protocol !== "https:" &&
    !(opts.allowLocalhost && isLocal && parsed.protocol === "http:")
  ) {
    throw new Error("AI endpoint must use https://");
  }
  if (!opts.allowLocalhost && PRIVATE_HOST_RE.test(parsed.hostname)) {
    throw new Error("Private or local network AI endpoints are not allowed in Cloud mode");
  }
  return parsed.toString().replace(/\/+$/, "");
}

export interface AiByokHandlerOptions {
  /** URL path prefix, e.g. `"/rpc/ai"` (Cloud) or `"/api/ai"` (local OSS). */
  prefix: string;
  /** Secret key used to derive the AES-256-GCM cookie encryption key. */
  secret: string;
  /** Allow `http://localhost` / `127.0.0.1` upstream endpoints (true in local OSS, false in Cloud). */
  allowLocalhost: boolean;
  /** Set `Secure` attribute on HttpOnly cookies (true on HTTPS/Cloud, false on local HTTP). */
  secureCookie: boolean;
  /** SameSite policy: `"None"` for cross-origin Cloud API, `"Lax"` for same-origin local OSS. */
  sameSite: "None" | "Lax";
  /** Optional server-side environment fallback key (e.g. local `OPENROUTER_API_KEY`). */
  envFallbackKey?: string;
  /** Allowed origins for OAuth `returnTo` redirects (prevents open redirects). */
  allowedReturnOrigins?: string[];
  /** Default URL to redirect back to after OpenRouter OAuth completes. */
  defaultReturnUrl: string;
  /** Optional public base URL for building the OAuth callback URL (defaults to request origin). */
  publicBaseUrl?: string;
  /** Optional custom fetch implementation for tests. */
  fetchImpl?: typeof fetch;
}

const KEY_COOKIE_MAX_AGE = 30 * 24 * 60 * 60; // 30 days
const PKCE_COOKIE_MAX_AGE = 10 * 60; // 10 minutes

function safeReturnUrl(raw: string | null, opts: AiByokHandlerOptions, reqOrigin: string): string {
  if (!raw) return opts.defaultReturnUrl;
  if (raw.startsWith("/") && !raw.startsWith("//")) return raw;
  try {
    const parsed = new URL(raw);
    const allowed = new Set([reqOrigin, ...(opts.allowedReturnOrigins ?? [])]);
    if (allowed.has(parsed.origin)) return parsed.toString();
  } catch {
    // fall through to default
  }
  return opts.defaultReturnUrl;
}

/**
 * Framework-agnostic Web Fetch handler for BYOK AI key management (AES-256-GCM HttpOnly cookies),
 * 1-click OpenRouter OAuth PKCE, and streaming OpenAI-compatible `/chat/completions` + `/models` proxy.
 * Shared by both local OSS (`packages/server`) and Ezzo Cloud (`ee/control-plane`).
 */
export async function handleAiByokRequest(
  request: Request,
  opts: AiByokHandlerOptions,
): Promise<Response | null> {
  const url = new URL(request.url);
  const prefix = opts.prefix.replace(/\/+$/, "");
  if (!url.pathname.startsWith(`${prefix}/`)) return null;
  const subPath = url.pathname.slice(prefix.length);
  const fetchImpl = opts.fetchImpl ?? fetch;

  const cookieHeader = request.headers.get("cookie");
  const readKey = async (): Promise<{
    apiKey: string;
    baseUrl: string;
    source: "oauth" | "manual" | "env";
  } | null> => {
    const rawCookie = parseCookieHeader(cookieHeader, AI_KEY_COOKIE);
    const decrypted = await decryptAiKeyPayload(rawCookie, opts.secret);
    if (decrypted) {
      const baseUrl = sanitizeUpstreamBaseUrl(decrypted.baseUrl, {
        allowLocalhost: opts.allowLocalhost,
      });
      return { apiKey: decrypted.apiKey, baseUrl, source: decrypted.source };
    }
    if (opts.envFallbackKey?.trim()) {
      return { apiKey: opts.envFallbackKey.trim(), baseUrl: OPENROUTER, source: "env" };
    }
    return null;
  };

  // GET <prefix>/key -> non-secret status & masked hint
  if (subPath === "/key" && request.method === "GET") {
    const resolved = await readKey().catch(() => null);
    const status: AiKeyStatus = resolved
      ? {
          connected: true,
          source: resolved.source,
          hint: formatKeyHint(resolved.apiKey),
          baseUrl: resolved.baseUrl,
        }
      : { connected: false, source: null };
    return Response.json(status);
  }

  // PUT <prefix>/key -> encrypt manual key into HttpOnly cookie (never persisted in DB or localStorage)
  if (subPath === "/key" && request.method === "PUT") {
    let body: { apiKey?: unknown; baseUrl?: unknown };
    try {
      body = (await request.json()) as { apiKey?: unknown; baseUrl?: unknown };
    } catch {
      return Response.json({ error: "Invalid JSON body" }, { status: 400 });
    }
    const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
    if (!apiKey) {
      return Response.json({ error: "API key is required" }, { status: 400 });
    }
    let baseUrl: string;
    try {
      baseUrl = sanitizeUpstreamBaseUrl(
        typeof body.baseUrl === "string" ? body.baseUrl : undefined,
        { allowLocalhost: opts.allowLocalhost },
      );
    } catch (err) {
      return Response.json(
        { error: err instanceof Error ? err.message : "Invalid endpoint URL" },
        { status: 400 },
      );
    }
    const encrypted = await encryptAiKeyPayload({ apiKey, baseUrl, source: "manual" }, opts.secret);
    const headers = new Headers({ "content-type": "application/json" });
    headers.append(
      "set-cookie",
      buildHttpOnlyCookie(AI_KEY_COOKIE, encrypted, {
        maxAge: KEY_COOKIE_MAX_AGE,
        secure: opts.secureCookie,
        sameSite: opts.sameSite,
      }),
    );
    return new Response(
      JSON.stringify({
        connected: true,
        source: "manual",
        hint: formatKeyHint(apiKey),
        baseUrl,
      } satisfies AiKeyStatus),
      { status: 200, headers },
    );
  }

  // DELETE <prefix>/key -> clear HttpOnly cookie
  if (subPath === "/key" && request.method === "DELETE") {
    const headers = new Headers({ "content-type": "application/json" });
    headers.append(
      "set-cookie",
      buildHttpOnlyCookie(AI_KEY_COOKIE, "", {
        maxAge: 0,
        secure: opts.secureCookie,
        sameSite: opts.sameSite,
      }),
    );
    const fallback = opts.envFallbackKey?.trim();
    const status: AiKeyStatus = fallback
      ? {
          connected: true,
          source: "env",
          hint: formatKeyHint(fallback),
          baseUrl: OPENROUTER,
        }
      : { connected: false, source: null };
    return new Response(JSON.stringify(status), { status: 200, headers });
  }

  // GET <prefix>/oauth/openrouter/start -> start 1-click OpenRouter OAuth PKCE flow
  if (subPath === "/oauth/openrouter/start" && request.method === "GET") {
    const returnTo = safeReturnUrl(url.searchParams.get("returnTo"), opts, url.origin);
    const { verifier, challenge } = await generatePkcePair();
    const publicBase = (opts.publicBaseUrl ?? url.origin).replace(/\/+$/, "");
    const callbackUrl = `${publicBase}${prefix}/oauth/openrouter/callback`;
    const authUrl = buildOpenRouterAuthUrl(callbackUrl, challenge);
    const pkceCookieVal = await encryptAiKeyPayload(
      { apiKey: verifier, baseUrl: returnTo, source: "oauth" },
      opts.secret,
    );
    const headers = new Headers({ location: authUrl });
    headers.append(
      "set-cookie",
      buildHttpOnlyCookie(AI_PKCE_COOKIE, pkceCookieVal, {
        maxAge: PKCE_COOKIE_MAX_AGE,
        secure: opts.secureCookie,
        sameSite: "Lax",
      }),
    );
    return new Response(null, { status: 302, headers });
  }

  // GET <prefix>/oauth/openrouter/callback -> exchange code + verifier for OpenRouter key into HttpOnly cookie
  if (subPath === "/oauth/openrouter/callback" && request.method === "GET") {
    const code = url.searchParams.get("code")?.trim();
    const pkceRaw = parseCookieHeader(cookieHeader, AI_PKCE_COOKIE);
    const pkce = await decryptAiKeyPayload(pkceRaw, opts.secret);
    const returnTo = pkce?.baseUrl || opts.defaultReturnUrl;

    if (!code || !pkce?.apiKey) {
      const errUrl = new URL(returnTo, url.origin);
      errUrl.searchParams.set("ai_oauth_error", "missing_code_or_verifier");
      return Response.redirect(errUrl.toString(), 302);
    }

    try {
      const apiKey = await exchangeOpenRouterCode(code, pkce.apiKey, fetchImpl);
      const encrypted = await encryptAiKeyPayload(
        { apiKey, baseUrl: OPENROUTER, source: "oauth" },
        opts.secret,
      );
      const headers = new Headers({ location: returnTo });
      headers.append(
        "set-cookie",
        buildHttpOnlyCookie(AI_KEY_COOKIE, encrypted, {
          maxAge: KEY_COOKIE_MAX_AGE,
          secure: opts.secureCookie,
          sameSite: opts.sameSite,
        }),
      );
      headers.append(
        "set-cookie",
        buildHttpOnlyCookie(AI_PKCE_COOKIE, "", {
          maxAge: 0,
          secure: opts.secureCookie,
          sameSite: "Lax",
        }),
      );
      return new Response(null, { status: 302, headers });
    } catch {
      const errUrl = new URL(returnTo, url.origin);
      errUrl.searchParams.set("ai_oauth_error", "exchange_failed");
      return Response.redirect(errUrl.toString(), 302);
    }
  }

  // GET <prefix>/models -> proxy model catalog
  if (subPath === "/models" && request.method === "GET") {
    const resolved = await readKey().catch(() => null);
    let baseUrl = resolved?.baseUrl ?? OPENROUTER;
    const requestedBase = url.searchParams.get("baseUrl");
    if (requestedBase) {
      try {
        baseUrl = sanitizeUpstreamBaseUrl(requestedBase, { allowLocalhost: opts.allowLocalhost });
      } catch (err) {
        return Response.json(
          { error: err instanceof Error ? err.message : "Invalid endpoint URL" },
          { status: 400 },
        );
      }
    }
    const upstream = await fetchImpl(`${baseUrl}/models`, {
      headers: resolved?.apiKey ? { authorization: `Bearer ${resolved.apiKey}` } : {},
    });
    const headers = new Headers({
      "content-type": upstream.headers.get("content-type") ?? "application/json",
    });
    return new Response(upstream.body, { status: upstream.status, headers });
  }

  // POST <prefix>/chat/completions -> streaming OpenAI-compatible proxy with decrypted HttpOnly key
  if (subPath === "/chat/completions" && request.method === "POST") {
    const resolved = await readKey().catch(() => null);
    if (!resolved) {
      return Response.json(
        {
          error: "No AI API key connected. Connect OpenRouter or add a key in Assistant settings.",
        },
        { status: 401 },
      );
    }
    const bodyText = await request.text();
    const upstream = await fetchImpl(`${resolved.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${resolved.apiKey}`,
        "x-title": "ezzo-low",
      },
      body: bodyText,
    });
    const headers = new Headers();
    const ct = upstream.headers.get("content-type");
    if (ct) headers.set("content-type", ct);
    headers.set("cache-control", "no-store");
    return new Response(upstream.body, { status: upstream.status, headers });
  }

  return null;
}

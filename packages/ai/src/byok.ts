import { OPENROUTER } from "./model";
import {
  getProvider,
  inferProviderFromBaseUrl,
  isProviderId,
  normalizeModelsResponse,
  PROVIDER_IDS,
  type ProviderId,
} from "./providers";

export const AI_KEY_COOKIE = "ezzo_ai_key";
export const AI_PKCE_COOKIE = "ezzo_ai_pkce";
/** Sentinel passed to the AI SDK when the server proxy injects the real key from the HttpOnly cookie. */
export const AI_PROXY_SENTINEL_KEY = "ezzo-httponly-proxy";

const ANTHROPIC_VERSION = "2023-06-01";

export interface AiKeyPayload {
  apiKey: string;
  baseUrl?: string;
  source: "oauth" | "manual";
}

export interface ProviderKeyEntry {
  apiKey?: string;
  baseUrl?: string;
  source: "oauth" | "manual";
}

export interface AiKeyVault {
  v: 2;
  keys: Partial<Record<ProviderId, ProviderKeyEntry>>;
}

export interface ProviderConnectionStatus {
  connected: boolean;
  source: "oauth" | "manual" | "env" | "local" | null;
  hint?: string;
  baseUrl?: string;
}

export interface AiKeyStatus {
  connected: boolean;
  source: "oauth" | "manual" | "env" | "local" | null;
  hint?: string;
  baseUrl?: string;
  allowLocalhost?: boolean;
  providers?: Partial<Record<ProviderId, ProviderConnectionStatus>>;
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

async function encryptJson(value: unknown, secret: string, version: "v1" | "v2"): Promise<string> {
  const key = await deriveAesKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)));
  const plaintext = textEncoder.encode(JSON.stringify(value));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext),
  );
  return `${version}.${toBase64Url(iv)}.${toBase64Url(ciphertext)}`;
}

async function decryptJson(
  token: string | undefined,
  secret: string,
): Promise<{ version: "v1" | "v2"; data: unknown } | null> {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || (parts[0] !== "v1" && parts[0] !== "v2")) return null;
  try {
    const iv = fromBase64Url(parts[1]!);
    const ciphertext = fromBase64Url(parts[2]!);
    if (iv.byteLength !== 12 || ciphertext.byteLength < 16) return null;
    const key = await deriveAesKey(secret);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
    return { version: parts[0], data: JSON.parse(textDecoder.decode(plain)) };
  } catch {
    return null;
  }
}

/** Encrypts a single-key v1 BYOK AI payload with AES-256-GCM for storage in an HttpOnly cookie. */
export async function encryptAiKeyPayload(payload: AiKeyPayload, secret: string): Promise<string> {
  return encryptJson(payload, secret, "v1");
}

/** Decrypts and authenticates a v1 AES-256-GCM HttpOnly cookie value. Returns null if invalid or tampered. */
export async function decryptAiKeyPayload(
  token: string | undefined,
  secret: string,
): Promise<AiKeyPayload | null> {
  const decoded = await decryptJson(token, secret);
  if (!decoded || decoded.version !== "v1") return null;
  const parsed = decoded.data as Partial<AiKeyPayload>;
  if (typeof parsed.apiKey !== "string" || parsed.apiKey.trim().length === 0) return null;
  return {
    apiKey: parsed.apiKey.trim(),
    ...(typeof parsed.baseUrl === "string" && parsed.baseUrl.trim()
      ? { baseUrl: parsed.baseUrl.trim() }
      : {}),
    source: parsed.source === "oauth" ? "oauth" : "manual",
  };
}

/** Encrypts a multi-provider v2 key vault with AES-256-GCM for storage in an HttpOnly cookie. */
export async function encryptAiKeyVault(vault: AiKeyVault, secret: string): Promise<string> {
  return encryptJson(vault, secret, "v2");
}

/**
 * Decrypts an HttpOnly AI cookie into a multi-provider `AiKeyVault`.
 * Transparently migrates legacy `v1` single-key cookies into `v2` without forcing re-authentication.
 */
export async function decryptAiKeyVault(
  token: string | undefined,
  secret: string,
): Promise<AiKeyVault | null> {
  const decoded = await decryptJson(token, secret);
  if (!decoded) return null;

  if (decoded.version === "v1") {
    const parsed = decoded.data as Partial<AiKeyPayload>;
    if (typeof parsed.apiKey !== "string" || !parsed.apiKey.trim()) return null;
    const provider = inferProviderFromBaseUrl(parsed.baseUrl);
    return {
      v: 2,
      keys: {
        [provider]: {
          apiKey: parsed.apiKey.trim(),
          ...(typeof parsed.baseUrl === "string" && parsed.baseUrl.trim()
            ? { baseUrl: parsed.baseUrl.trim() }
            : {}),
          source: parsed.source === "oauth" ? "oauth" : "manual",
        },
      },
    };
  }

  const raw = decoded.data as Partial<AiKeyVault>;
  if (!raw || typeof raw !== "object" || !raw.keys || typeof raw.keys !== "object") return null;
  const cleanKeys: Partial<Record<ProviderId, ProviderKeyEntry>> = {};
  for (const [id, entry] of Object.entries(raw.keys)) {
    if (!isProviderId(id) || !entry || typeof entry !== "object") continue;
    const apiKey =
      typeof entry.apiKey === "string" && entry.apiKey.trim() ? entry.apiKey.trim() : undefined;
    const baseUrl =
      typeof entry.baseUrl === "string" && entry.baseUrl.trim() ? entry.baseUrl.trim() : undefined;
    if (!apiKey && !baseUrl) continue;
    cleanKeys[id] = {
      ...(apiKey ? { apiKey } : {}),
      ...(baseUrl ? { baseUrl } : {}),
      source: entry.source === "oauth" ? "oauth" : "manual",
    };
  }
  return { v: 2, keys: cleanKeys };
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

/** Validates and normalizes an upstream AI endpoint URL with SSRF protection. */
export function sanitizeUpstreamBaseUrl(
  raw: string | undefined,
  opts: { allowLocalhost: boolean; fallback?: string },
): string {
  const candidate = (raw ?? "").trim() || opts.fallback || OPENROUTER;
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
  /** Optional server-side OpenRouter environment fallback key (legacy shorthand). */
  envFallbackKey?: string;
  /** Optional server-side environment fallback keys per provider (local OSS `.env.local`). */
  envFallbackKeys?: Partial<Record<ProviderId, string>>;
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

type ResolvedProviderAuth = {
  providerId: ProviderId;
  apiKey?: string;
  baseUrl: string;
  source: "oauth" | "manual" | "env" | "local";
};

function envKeyFor(providerId: ProviderId, opts: AiByokHandlerOptions): string | undefined {
  const fromMap = opts.envFallbackKeys?.[providerId]?.trim();
  if (fromMap) return fromMap;
  if (providerId === "openrouter" && opts.envFallbackKey?.trim()) {
    return opts.envFallbackKey.trim();
  }
  return undefined;
}

function resolveProviderAuth(
  providerId: ProviderId,
  vault: AiKeyVault | null,
  opts: AiByokHandlerOptions,
): ResolvedProviderAuth | null {
  const spec = getProvider(providerId);
  if (spec.localOnly && !opts.allowLocalhost) return null;

  const entry = vault?.keys[providerId];
  if (entry) {
    try {
      const baseUrl = sanitizeUpstreamBaseUrl(entry.baseUrl || spec.defaultBaseUrl, {
        allowLocalhost: opts.allowLocalhost,
        fallback: spec.defaultBaseUrl || OPENROUTER,
      });
      if (!spec.requiresKey || entry.apiKey) {
        return {
          providerId,
          ...(entry.apiKey ? { apiKey: entry.apiKey } : {}),
          baseUrl,
          source: entry.source,
        };
      }
    } catch {
      return null;
    }
  }

  const envKey = envKeyFor(providerId, opts);
  if (envKey && spec.defaultBaseUrl) {
    return {
      providerId,
      apiKey: envKey,
      baseUrl: spec.defaultBaseUrl,
      source: "env",
    };
  }

  if (spec.localOnly && opts.allowLocalhost && spec.defaultBaseUrl) {
    return {
      providerId,
      baseUrl: spec.defaultBaseUrl,
      source: "local",
    };
  }

  return null;
}

function buildStatus(vault: AiKeyVault | null, opts: AiByokHandlerOptions): AiKeyStatus {
  const providers: Partial<Record<ProviderId, ProviderConnectionStatus>> = {};
  let primary: ResolvedProviderAuth | null = null;

  for (const id of PROVIDER_IDS) {
    const resolved = resolveProviderAuth(id, vault, opts);
    if (resolved) {
      providers[id] = {
        connected: true,
        source: resolved.source,
        ...(resolved.apiKey ? { hint: formatKeyHint(resolved.apiKey) } : {}),
        baseUrl: resolved.baseUrl,
      };
      if (!primary && (id === "openrouter" || resolved.source !== "local")) {
        primary = resolved;
      }
    } else {
      providers[id] = { connected: false, source: null };
    }
  }

  if (!primary) {
    // Fallback to a connected local provider if no cloud provider is connected
    for (const id of PROVIDER_IDS) {
      const resolved = resolveProviderAuth(id, vault, opts);
      if (resolved) {
        primary = resolved;
        break;
      }
    }
  }

  return {
    connected: Boolean(primary),
    source: primary?.source ?? null,
    ...(primary?.apiKey ? { hint: formatKeyHint(primary.apiKey) } : {}),
    ...(primary?.baseUrl ? { baseUrl: primary.baseUrl } : {}),
    allowLocalhost: opts.allowLocalhost,
    providers,
  };
}

export interface KeyVerifyResult {
  ok: boolean;
  verified: boolean;
  status?: number;
  modelCount?: number;
  message?: string;
}

function normalizeProviderBaseUrl(providerId: ProviderId, baseUrl: string): string {
  const clean = baseUrl.replace(/\/+$/, "");
  if (providerId === "azure" && !/\/openai(\/|$)/i.test(clean)) {
    return `${clean}/openai/v1`;
  }
  return clean;
}

async function verifyProviderKey(
  providerId: ProviderId,
  baseUrl: string,
  apiKey: string | undefined,
  fetchImpl: typeof fetch,
): Promise<KeyVerifyResult> {
  const spec = getProvider(providerId);
  const headers: Record<string, string> = {};
  if (spec.protocol === "anthropic") {
    if (apiKey) headers["x-api-key"] = apiKey;
    headers["anthropic-version"] = ANTHROPIC_VERSION;
  } else if (spec.protocol === "azure") {
    if (apiKey) headers["api-key"] = apiKey;
  } else if (apiKey) {
    headers.authorization = `Bearer ${apiKey}`;
  }

  // OpenRouter's /models is public (returns 200 even with a bad key), so verify against /auth/key.
  const verifyUrl =
    providerId === "openrouter" && baseUrl === OPENROUTER
      ? `${OPENROUTER}/auth/key`
      : `${baseUrl}/models`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetchImpl(verifyUrl, { headers, signal: controller.signal });
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        verified: false,
        status: res.status,
        message: `${spec.label} rejected this API key (${res.status}). Double-check the key and try again.`,
      };
    }
    if (res.ok) {
      let modelCount: number | undefined;
      if (verifyUrl.endsWith("/models")) {
        const json = await res.json().catch(() => null);
        if (json) modelCount = normalizeModelsResponse(providerId, json).length;
      }
      return {
        ok: true,
        verified: true,
        status: res.status,
        ...(modelCount !== undefined ? { modelCount } : {}),
        message:
          modelCount !== undefined
            ? `${spec.label} verified (${modelCount} models available).`
            : `${spec.label} key verified.`,
      };
    }
    return {
      ok: true,
      verified: false,
      status: res.status,
      message: `${spec.label} saved (verification returned ${res.status}).`,
    };
  } catch {
    return {
      ok: true,
      verified: false,
      message: `${spec.label} saved (could not reach endpoint to verify).`,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Framework-agnostic Web Fetch handler for multi-provider BYOK AI key management
 * (AES-256-GCM HttpOnly cookies), 1-click OpenRouter OAuth PKCE, and streaming
 * OpenAI-compatible + native Anthropic Messages API proxying.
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
  const readVault = async (): Promise<AiKeyVault | null> => {
    const rawCookie = parseCookieHeader(cookieHeader, AI_KEY_COOKIE);
    return decryptAiKeyVault(rawCookie, opts.secret);
  };

  // GET <prefix>/key -> non-secret status & masked hints for all providers
  if (subPath === "/key" && request.method === "GET") {
    const vault = await readVault();
    return Response.json(buildStatus(vault, opts));
  }

  // PUT <prefix>/key -> verify (when requested) and encrypt provider key/baseUrl into multi-provider HttpOnly cookie
  if (subPath === "/key" && request.method === "PUT") {
    let body: { provider?: unknown; apiKey?: unknown; baseUrl?: unknown; verify?: unknown };
    try {
      body = (await request.json()) as {
        provider?: unknown;
        apiKey?: unknown;
        baseUrl?: unknown;
        verify?: unknown;
      };
    } catch {
      return Response.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const rawBaseUrl = typeof body.baseUrl === "string" ? body.baseUrl.trim() : undefined;
    const providerId: ProviderId = isProviderId(body.provider)
      ? body.provider
      : inferProviderFromBaseUrl(rawBaseUrl);
    const spec = getProvider(providerId);

    if (spec.localOnly && !opts.allowLocalhost) {
      return Response.json(
        { error: `${spec.label} is only available in local OSS mode.` },
        { status: 400 },
      );
    }

    const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
    if (spec.requiresKey && !apiKey) {
      return Response.json({ error: `${spec.label} API key is required` }, { status: 400 });
    }
    if (spec.requiresBaseUrl && !rawBaseUrl) {
      return Response.json({ error: `${spec.label} endpoint URL is required` }, { status: 400 });
    }

    let baseUrl: string;
    try {
      baseUrl = normalizeProviderBaseUrl(
        providerId,
        sanitizeUpstreamBaseUrl(rawBaseUrl || spec.defaultBaseUrl, {
          allowLocalhost: opts.allowLocalhost,
          fallback: spec.defaultBaseUrl || OPENROUTER,
        }),
      );
    } catch (err) {
      return Response.json(
        { error: err instanceof Error ? err.message : "Invalid endpoint URL" },
        { status: 400 },
      );
    }

    let verification: KeyVerifyResult | undefined;
    if (body.verify !== false && (apiKey || spec.localOnly)) {
      verification = await verifyProviderKey(providerId, baseUrl, apiKey || undefined, fetchImpl);
      if (!verification.ok) {
        return Response.json({ error: verification.message }, { status: 400 });
      }
    }

    const existing = (await readVault()) ?? { v: 2 as const, keys: {} };
    const nextVault: AiKeyVault = {
      v: 2,
      keys: {
        ...existing.keys,
        [providerId]: {
          ...(apiKey ? { apiKey } : {}),
          baseUrl,
          source: "manual",
        },
      },
    };
    const encrypted = await encryptAiKeyVault(nextVault, opts.secret);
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
        ...buildStatus(nextVault, opts),
        ...(verification ? { verification } : {}),
      }),
      { status: 200, headers },
    );
  }

  // POST <prefix>/key/verify -> verify an already-connected provider key without exposing it
  if (subPath === "/key/verify" && request.method === "POST") {
    let body: { provider?: unknown } = {};
    try {
      body = (await request.json()) as { provider?: unknown };
    } catch {
      // default to openrouter
    }
    const providerId: ProviderId = isProviderId(body.provider) ? body.provider : "openrouter";
    const vault = await readVault();
    const resolved = resolveProviderAuth(providerId, vault, opts);
    if (!resolved) {
      return Response.json(
        {
          ok: false,
          verified: false,
          message: `No ${getProvider(providerId).label} key connected.`,
        },
        { status: 404 },
      );
    }
    const result = await verifyProviderKey(
      providerId,
      resolved.baseUrl,
      resolved.apiKey,
      fetchImpl,
    );
    return Response.json(result, { status: result.ok ? 200 : 400 });
  }

  // DELETE <prefix>/key[?provider=<id>] -> clear one provider or entire HttpOnly cookie
  if (subPath === "/key" && request.method === "DELETE") {
    const providerParam = url.searchParams.get("provider");
    const headers = new Headers({ "content-type": "application/json" });

    if (providerParam && isProviderId(providerParam)) {
      const existing = (await readVault()) ?? { v: 2 as const, keys: {} };
      const { [providerParam]: _removed, ...rest } = existing.keys;
      const nextVault: AiKeyVault = { v: 2, keys: rest };
      const hasAny = Object.keys(rest).length > 0;
      const cookieVal = hasAny ? await encryptAiKeyVault(nextVault, opts.secret) : "";
      headers.append(
        "set-cookie",
        buildHttpOnlyCookie(AI_KEY_COOKIE, cookieVal, {
          maxAge: hasAny ? KEY_COOKIE_MAX_AGE : 0,
          secure: opts.secureCookie,
          sameSite: opts.sameSite,
        }),
      );
      return new Response(JSON.stringify(buildStatus(nextVault, opts)), { status: 200, headers });
    }

    headers.append(
      "set-cookie",
      buildHttpOnlyCookie(AI_KEY_COOKIE, "", {
        maxAge: 0,
        secure: opts.secureCookie,
        sameSite: opts.sameSite,
      }),
    );
    return new Response(JSON.stringify(buildStatus(null, opts)), { status: 200, headers });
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

  // GET <prefix>/oauth/openrouter/callback -> exchange code + verifier for OpenRouter key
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
      const existing = (await readVault()) ?? { v: 2 as const, keys: {} };
      const nextVault: AiKeyVault = {
        v: 2,
        keys: {
          ...existing.keys,
          openrouter: { apiKey, baseUrl: OPENROUTER, source: "oauth" },
        },
      };
      const encrypted = await encryptAiKeyVault(nextVault, opts.secret);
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

  // Provider-scoped routes: /p/:providerId/(models|chat/completions|messages)
  const providerMatch = /^\/p\/([^/]+)(\/.*)$/.exec(subPath);
  const routeProviderId: ProviderId | null = providerMatch
    ? isProviderId(providerMatch[1])
      ? providerMatch[1]
      : null
    : null;
  if (providerMatch && !routeProviderId) {
    return Response.json({ error: `Unknown AI provider: ${providerMatch[1]}` }, { status: 400 });
  }
  const innerPath = providerMatch ? providerMatch[2]! : subPath;
  const targetProvider: ProviderId = routeProviderId ?? "openrouter";

  // GET <prefix>/p/:providerId/models or legacy GET <prefix>/models
  if (innerPath === "/models" && request.method === "GET") {
    const vault = await readVault();
    const spec = getProvider(targetProvider);
    if (spec.localOnly && !opts.allowLocalhost) {
      return Response.json({ data: [] });
    }
    const resolved = resolveProviderAuth(targetProvider, vault, opts);
    let baseUrl = resolved?.baseUrl ?? spec.defaultBaseUrl;
    const requestedBase = url.searchParams.get("baseUrl");
    if (requestedBase) {
      try {
        baseUrl = sanitizeUpstreamBaseUrl(requestedBase, {
          allowLocalhost: opts.allowLocalhost,
          fallback: spec.defaultBaseUrl || OPENROUTER,
        });
      } catch (err) {
        return Response.json(
          { error: err instanceof Error ? err.message : "Invalid endpoint URL" },
          { status: 400 },
        );
      }
    }
    if (!baseUrl) return Response.json({ data: [] });

    // Providers that require a key cannot list models without one (except OpenRouter's public catalog).
    if (spec.requiresKey && targetProvider !== "openrouter" && !resolved?.apiKey) {
      return Response.json({ data: spec.staticModels });
    }

    const upstreamHeaders: Record<string, string> = {};
    if (spec.protocol === "anthropic") {
      if (resolved?.apiKey) upstreamHeaders["x-api-key"] = resolved.apiKey;
      upstreamHeaders["anthropic-version"] = ANTHROPIC_VERSION;
    } else if (spec.protocol === "azure") {
      if (resolved?.apiKey) upstreamHeaders["api-key"] = resolved.apiKey;
    } else if (resolved?.apiKey) {
      upstreamHeaders.authorization = `Bearer ${resolved.apiKey}`;
    }

    try {
      const upstream = await fetchImpl(`${baseUrl}/models`, { headers: upstreamHeaders });
      if (!upstream.ok) {
        return Response.json({ data: spec.staticModels });
      }
      const json = await upstream.json();
      const normalized = normalizeModelsResponse(targetProvider, json);
      return Response.json({
        data: normalized.length > 0 ? normalized : spec.staticModels,
      });
    } catch {
      return Response.json({ data: spec.staticModels });
    }
  }

  // POST <prefix>/p/:providerId/messages -> native Anthropic Messages API streaming proxy
  if (innerPath === "/messages" && request.method === "POST") {
    const vault = await readVault();
    const resolved = resolveProviderAuth(targetProvider, vault, opts);
    if (!resolved?.apiKey) {
      return Response.json(
        {
          error: `No ${getProvider(targetProvider).label} API key connected. Add a key in Assistant settings.`,
        },
        { status: 401 },
      );
    }
    const bodyText = await request.text();
    const upstreamHeaders: Record<string, string> = {
      "content-type": "application/json",
      "x-api-key": resolved.apiKey,
      "anthropic-version": request.headers.get("anthropic-version") ?? ANTHROPIC_VERSION,
    };
    const beta = request.headers.get("anthropic-beta");
    if (beta) upstreamHeaders["anthropic-beta"] = beta;

    const upstream = await fetchImpl(`${resolved.baseUrl}/messages`, {
      method: "POST",
      headers: upstreamHeaders,
      body: bodyText,
    });
    const headers = new Headers();
    const ct = upstream.headers.get("content-type");
    if (ct) headers.set("content-type", ct);
    headers.set("cache-control", "no-store");
    return new Response(upstream.body, { status: upstream.status, headers });
  }

  // POST <prefix>/p/:providerId/chat/completions or legacy POST <prefix>/chat/completions
  if (innerPath === "/chat/completions" && request.method === "POST") {
    const vault = await readVault();
    const spec = getProvider(targetProvider);
    const resolved = resolveProviderAuth(targetProvider, vault, opts);
    if (!resolved || (spec.requiresKey && !resolved.apiKey)) {
      return Response.json(
        {
          error: `No ${spec.label} API key connected. Connect OpenRouter or add a ${spec.label} key in Assistant settings.`,
        },
        { status: 401 },
      );
    }
    const bodyText = await request.text();
    const upstreamHeaders: Record<string, string> = {
      "content-type": "application/json",
      "x-title": "ezzo-low",
    };
    if (resolved.apiKey) {
      if (spec.protocol === "azure") {
        upstreamHeaders["api-key"] = resolved.apiKey;
      } else {
        upstreamHeaders.authorization = `Bearer ${resolved.apiKey}`;
      }
    }
    const upstream = await fetchImpl(`${resolved.baseUrl}/chat/completions`, {
      method: "POST",
      headers: upstreamHeaders,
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

/**
 * Server-side Auth Hardening for `ee/control-plane`:
 *  1. Closed-beta / staging Signup Gate (`SIGNUP_DISABLED`, `SIGNUP_ALLOWLIST`, `SIGNUP_INVITE_CODE`).
 *  2. Canonical Cloudflare Turnstile Siteverify (`TURNSTILE_SECRET` + action + hostname allowlist).
 */

export interface SignupGateOptions {
  email: string;
  signupDisabled?: boolean;
  allowlistRaw?: string;
  inviteCodeExpected?: string;
  inviteCodeProvided?: string | null;
}

export type GateResult = { ok: true } | { ok: false; status: 403; error: string };

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Matches an email against a comma-separated allowlist of exact emails (`alice@ezzo.app`)
 * or domain wildcards (`*@ezzo.app`).
 */
export function isEmailAllowlisted(email: string, allowlistRaw: string): boolean {
  const normalized = email.trim().toLowerCase();
  const atIdx = normalized.lastIndexOf("@");
  if (atIdx <= 0) return false;
  const domain = normalized.slice(atIdx + 1);

  const entries = allowlistRaw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  for (const entry of entries) {
    if (entry.startsWith("*@")) {
      if (domain === entry.slice(2)) return true;
    } else if (entry === normalized) {
      return true;
    }
  }
  return false;
}

export function evaluateSignupGate(options: SignupGateOptions): GateResult {
  if (options.signupDisabled) {
    return { ok: false, status: 403, error: "Public sign-ups are currently disabled." };
  }

  if (options.inviteCodeExpected?.trim()) {
    const provided = (options.inviteCodeProvided ?? "").trim();
    if (!provided || !constantTimeEqual(provided, options.inviteCodeExpected.trim())) {
      return {
        ok: false,
        status: 403,
        error: "A valid invite code is required to create an account.",
      };
    }
  }

  if (options.allowlistRaw?.trim()) {
    if (!isEmailAllowlisted(options.email, options.allowlistRaw)) {
      return {
        ok: false,
        status: 403,
        error: "This email is not on the invite allowlist for this environment.",
      };
    }
  }

  return { ok: true };
}

export function extractAllowedHostnames(allowedOriginsRaw?: string): Set<string> {
  const out = new Set<string>();
  for (const raw of (allowedOriginsRaw ?? "").split(",")) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      out.add(new URL(trimmed).hostname.toLowerCase());
    } catch {
      out.add(trimmed.toLowerCase());
    }
  }
  return out;
}

export interface TurnstileVerifyOptions {
  secret: string;
  token: string | null | undefined;
  remoteIp?: string | null;
  expectedAction: "signup" | "signin";
  expectedHostnames: Set<string>;
  fetchImpl?: typeof fetch;
}

/**
 * Canonical Cloudflare Turnstile server-side Siteverify.
 * Fails closed on missing token, network error, non-2xx, action mismatch, or hostname mismatch.
 */
export async function verifyTurnstileToken(options: TurnstileVerifyOptions): Promise<GateResult> {
  const { secret, token, remoteIp, expectedAction, expectedHostnames } = options;
  if (
    typeof token !== "string" ||
    token.length === 0 ||
    token.length > 2048 ||
    expectedHostnames.size === 0
  ) {
    return { ok: false, status: 403, error: "Bot verification (Turnstile) is required." };
  }

  const body = new URLSearchParams({
    secret,
    response: token,
    ...(remoteIp ? { remoteip: remoteIp } : {}),
  });

  let result: { success?: boolean; action?: string; hostname?: string };
  try {
    const fetcher = options.fetchImpl ?? globalThis.fetch;
    const res = await fetcher("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      signal: AbortSignal.timeout(10_000),
      body,
    });
    if (!res.ok) {
      return { ok: false, status: 403, error: "Bot verification service unavailable." };
    }
    result = (await res.json()) as { success?: boolean; action?: string; hostname?: string };
  } catch {
    return { ok: false, status: 403, error: "Bot verification failed." };
  }

  if (
    result.success !== true ||
    result.action !== expectedAction ||
    !result.hostname ||
    !expectedHostnames.has(result.hostname.toLowerCase())
  ) {
    return { ok: false, status: 403, error: "Bot verification rejected. Please try again." };
  }

  return { ok: true };
}

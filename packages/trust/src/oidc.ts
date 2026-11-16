import { z } from "zod";

/** One RSA signing key from GitHub's published key set, including its identifier. */
export type GithubJwk = JsonWebKey & { kid: string; alg?: string; use?: string };
/** Supplies GitHub signing keys; forceRefresh bypasses a provider's cache when possible. */
export type JwksSource = (forceRefresh?: boolean) => Promise<{ keys: GithubJwk[] }>;
/** Verified GitHub workflow claims used to identify a deployment. */
export type GithubOidcClaims = z.infer<typeof claimsSchema>;
const claimsSchema = z
  .object({
    iss: z.string(),
    aud: z.union([z.string(), z.array(z.string())]),
    sub: z.string(),
    exp: z.number(),
    nbf: z.number().optional(),
    iat: z.number().optional(),
    repository: z.string().optional(),
    repository_owner: z.string().optional(),
    repository_id: z.union([z.string(), z.number()]).optional(),
    repository_owner_id: z.union([z.string(), z.number()]).optional(),
    actor_id: z.union([z.string(), z.number()]).optional(),
    ref: z.string().optional(),
    sha: z.string().optional(),
    environment: z.string().optional(),
    workflow: z.string().optional(),
    job_workflow_ref: z.string().optional(),
    run_id: z.union([z.string(), z.number()]).optional(),
    run_attempt: z.union([z.string(), z.number()]).optional(),
    run_number: z.union([z.string(), z.number()]).optional(),
    event_name: z.string().optional(),
    actor: z.string().optional(),
  })
  .passthrough();
/** Stable machine-readable verification failure. */
export type OidcFailureReason =
  | "token_too_large"
  | "malformed_token"
  | "invalid_header"
  | "unsupported_algorithm"
  | "invalid_type"
  | "jwks_unavailable"
  | "jwks_invalid"
  | "unknown_key"
  | "invalid_signature"
  | "invalid_claims"
  | "wrong_issuer"
  | "wrong_audience"
  | "expired"
  | "not_yet_valid"
  | "wrong_owner"
  | "wrong_repository"
  | "wrong_owner_id"
  | "wrong_repository_id"
  | "wrong_ref"
  | "wrong_environment"
  | "invalid_expected_identity";
/** Verification error with a safe reason that callers can map to a response. */
export class OidcVerificationError extends Error {
  /** Creates an error with a safe, non-secret reason identifier. */
  constructor(public readonly reason: OidcFailureReason) {
    super(`OIDC verification failed: ${reason}`);
    this.name = "OidcVerificationError";
  }
}
/** Verification policy, with injectable JWKS and clock for isolated tests. */
export type OidcOptions = {
  audience: string;
  expected: {
    owner: string;
    repo: string;
    ownerId?: number;
    repoId?: number;
    refs?: string[];
    environments?: string[];
  };
  issuer?: string;
  jwks?: JwksSource;
  now?: () => number;
  clockSkewSeconds?: number;
};

const jwksUrl = "https://token.actions.githubusercontent.com/.well-known/jwks";
const JWKS_TIMEOUT_MS = 5_000; // Bound verification latency when GitHub's key endpoint stalls.
// Five minutes avoids a fetch on every callback while limiting how long a rotated key can linger.
const JWKS_CACHE_MS = 5 * 60_000;
// Unknown kids may be attacker-controlled; cap forced refreshes to one per source per ten seconds.
const UNKNOWN_KEY_REFRESH_LIMIT_MS = 10_000;
type JwksFetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/**
 * Creates an isolated JWKS source with its own five-minute cache. Returns a source function;
 * fetch failures throw `OidcVerificationError` with `jwks_unavailable`, and malformed documents
 * throw it with `jwks_invalid`.
 */
export function createJwksSource(fetcher: JwksFetcher = fetch): JwksSource {
  let cachedKeys: { keys: GithubJwk[] } | undefined;
  let cachedAt = 0;
  let lastRefresh = 0;
  return async (force = false): Promise<{ keys: GithubJwk[] }> => {
    const now = Date.now();
    if (!force && cachedKeys && now - cachedAt < JWKS_CACHE_MS) return cachedKeys;
    if (force && now - lastRefresh < UNKNOWN_KEY_REFRESH_LIMIT_MS && cachedKeys) return cachedKeys;
    if (force) lastRefresh = now;
    let response: Response;
    try {
      response = await fetcher(jwksUrl, { signal: AbortSignal.timeout(JWKS_TIMEOUT_MS) });
    } catch {
      throw new OidcVerificationError("jwks_unavailable");
    }
    if (!response.ok) throw new OidcVerificationError("jwks_unavailable");
    const jwkSchema = z
      .object({
        kty: z.literal("RSA"),
        kid: z.string().min(1),
        n: z.string().min(1),
        e: z.string().min(1),
        alg: z.literal("RS256").optional(),
        use: z.literal("sig").optional(),
      })
      .passthrough();
    let document: unknown;
    try {
      document = await response.json();
    } catch {
      throw new OidcVerificationError("jwks_invalid");
    }
    const parsed = z.object({ keys: z.array(jwkSchema) }).safeParse(document);
    if (!parsed.success) throw new OidcVerificationError("jwks_invalid");
    cachedKeys = { keys: parsed.data.keys };
    cachedAt = now;
    return cachedKeys;
  };
}

// The default source shares a bounded cache for normal callers; tests and isolated callers can create their own.
const defaultJwks = createJwksSource();

/** Parses a positive safe GitHub ID number or canonical decimal string; returns undefined otherwise. */
export function parseGithubId(value: unknown): number | undefined {
  if (typeof value === "number")
    return Number.isSafeInteger(value) && value > 0 ? value : undefined;
  if (typeof value !== "string" || !/^[1-9][0-9]*$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function decodePart(part: string): unknown {
  try {
    return JSON.parse(
      new TextDecoder().decode(
        Uint8Array.from(atob(part.replace(/-/g, "+").replace(/_/g, "/")), (character) =>
          character.charCodeAt(0),
        ),
      ),
    );
  } catch {
    throw new OidcVerificationError("malformed_token");
  }
}
/**
 * Verifies a GitHub JWT against a required owner and repository identity, signature, issuer, audience,
 * time claims, and optional ref/environment constraints. Returns typed claims or throws
 * OidcVerificationError. Reasons: token_too_large, malformed_token, invalid_header,
 * unsupported_algorithm, invalid_type, jwks_unavailable, jwks_invalid, unknown_key,
 * invalid_signature, invalid_claims, wrong_issuer, wrong_audience, expired, not_yet_valid,
 * wrong_owner, wrong_repository, wrong_owner_id, wrong_repository_id, wrong_ref, wrong_environment,
 * invalid_expected_identity.
 */
export async function verifyGithubOidcToken(
  token: string,
  options: OidcOptions,
): Promise<GithubOidcClaims> {
  if (!options.expected?.owner || !options.expected.repo)
    throw new OidcVerificationError("invalid_expected_identity");
  if (token.length > 16_384) throw new OidcVerificationError("token_too_large");
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((part) => part.length === 0))
    throw new OidcVerificationError("malformed_token");
  const [encodedHeader, encodedPayload, encodedSignature] = parts;
  if (!encodedHeader || !encodedPayload || !encodedSignature)
    throw new OidcVerificationError("malformed_token");
  const header = z
    .object({ alg: z.string(), kid: z.string(), typ: z.string() })
    .passthrough()
    .safeParse(decodePart(encodedHeader));
  if (!header.success) throw new OidcVerificationError("invalid_header");
  if (header.data.alg !== "RS256") throw new OidcVerificationError("unsupported_algorithm");
  if (header.data.typ !== "JWT") throw new OidcVerificationError("invalid_type");
  const getKeys = options.jwks ?? defaultJwks;
  const loadKeys = async (forceRefresh: boolean): Promise<{ keys: GithubJwk[] }> => {
    try {
      return await getKeys(forceRefresh);
    } catch (error) {
      if (error instanceof OidcVerificationError) throw error;
      throw new OidcVerificationError("jwks_unavailable");
    }
  };
  let keys = await loadKeys(false);
  let jwk = keys.keys.find((key) => key.kid === header.data.kid);
  if (!jwk) {
    keys = await loadKeys(true);
    jwk = keys.keys.find((key) => key.kid === header.data.kid);
  }
  if (!jwk) throw new OidcVerificationError("unknown_key");
  let validSignature = false;
  try {
    const key = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const signatureBytes = Uint8Array.from(
      atob(encodedSignature.replace(/-/g, "+").replace(/_/g, "/")),
      (character) => character.charCodeAt(0),
    );
    validSignature = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      signatureBytes,
      new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`),
    );
  } catch {
    throw new OidcVerificationError("invalid_signature");
  }
  if (!validSignature) throw new OidcVerificationError("invalid_signature");
  const parsedClaims = claimsSchema.safeParse(decodePart(encodedPayload));
  if (!parsedClaims.success) throw new OidcVerificationError("invalid_claims");
  const claims = parsedClaims.data;
  const now = (options.now?.() ?? Date.now()) / 1000;
  const skew = options.clockSkewSeconds ?? 0;
  if (claims.iss !== (options.issuer ?? "https://token.actions.githubusercontent.com"))
    throw new OidcVerificationError("wrong_issuer");
  if (!(Array.isArray(claims.aud) ? claims.aud : [claims.aud]).includes(options.audience))
    throw new OidcVerificationError("wrong_audience");
  if (claims.exp <= now) throw new OidcVerificationError("expired");
  if (
    (claims.nbf !== undefined && claims.nbf > now + skew) ||
    (claims.iat !== undefined && claims.iat > now + skew)
  )
    throw new OidcVerificationError("not_yet_valid");
  const expected = options.expected;
  if (claims.repository_owner?.toLowerCase() !== expected.owner.toLowerCase())
    throw new OidcVerificationError("wrong_owner");
  if (claims.repository?.toLowerCase() !== `${expected.owner}/${expected.repo}`.toLowerCase())
    throw new OidcVerificationError("wrong_repository");
  if (
    expected.ownerId !== undefined &&
    parseGithubId(claims.repository_owner_id) !== expected.ownerId
  )
    throw new OidcVerificationError("wrong_owner_id");
  if (expected.repoId !== undefined && parseGithubId(claims.repository_id) !== expected.repoId)
    throw new OidcVerificationError("wrong_repository_id");
  if (expected.refs && (!claims.ref || !expected.refs.includes(claims.ref)))
    throw new OidcVerificationError("wrong_ref");
  if (
    expected.environments &&
    (!claims.environment || !expected.environments.includes(claims.environment))
  )
    throw new OidcVerificationError("wrong_environment");
  return claims;
}

/** Parsed GitHub subject claim in legacy or immutable form, including environment and PR subjects. */
export type ParsedSubject = {
  owner: string;
  repo: string;
  ownerId?: number;
  repoId?: number;
  context:
    | { kind: "ref"; ref: string }
    | { kind: "environment"; environment: string }
    | { kind: "pull_request" };
};
/** Parses documented legacy or immutable GitHub subjects; unsupported layouts return undefined.
 * Formats follow https://docs.github.com/en/actions/reference/security/oidc#example-subject-claims
 * and https://docs.github.com/en/actions/reference/security/oidc#immutable-subject-claims.
 */
export function parseSubject(sub: string): ParsedSubject | undefined {
  const match =
    /^repo:([^/@:]+)(?:@(\d+))?\/([^/@:]+)(?:@(\d+))?:(ref:(.+)|environment:(.+)|pull_request)$/.exec(
      sub,
    );
  if (!match) return undefined;
  const [, owner, ownerId, repo, repoId, refPart, ref, environment] = match;
  if (!owner || !repo) return undefined;
  const context: ParsedSubject["context"] = refPart?.startsWith("ref:")
    ? { kind: "ref", ref: ref ?? "" }
    : environment
      ? { kind: "environment", environment }
      : { kind: "pull_request" };
  return {
    owner,
    repo,
    ...(ownerId ? { ownerId: Number(ownerId) } : {}),
    ...(repoId ? { repoId: Number(repoId) } : {}),
    context,
  };
}

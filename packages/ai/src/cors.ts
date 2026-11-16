export type ProviderSpec = {
  name: string;
  endpoint: string;
  requestHeaders: readonly string[];
  local?: boolean;
};

export type PreflightResult = {
  status: number;
  allowOrigin: string | null;
  allowMethods: string | null;
  allowHeaders: string | null;
  allowCredentials: string | null;
  maxAge: string | null;
};

export type PostProbeResult = {
  status: number;
  allowOrigin: string | null;
};

export type Verdict = "direct" | "needs relay" | "unknown";

export type ProviderAssessment = {
  provider: string;
  endpoint: string;
  preflightStatus: number | null;
  allowsOrigin: boolean;
  allowsAuthHeader: boolean;
  readableErrors: boolean;
  verdict: Verdict;
  note: string;
  preflight?: PreflightResult;
  post?: PostProbeResult;
};

export const ORIGIN = "http://localhost:5199";
export const USER_AGENT = "ezzo-low-cors-check";

export const STANDARD_HEADERS = ["authorization", "content-type"] as const;
export const ANTHROPIC_HEADERS = [
  "authorization",
  "content-type",
  "x-api-key",
  "anthropic-version",
  "anthropic-dangerous-direct-browser-access",
] as const;

export const PROVIDERS: readonly ProviderSpec[] = [
  {
    name: "OpenRouter",
    endpoint: "https://openrouter.ai/api/v1/chat/completions",
    requestHeaders: STANDARD_HEADERS,
  },
  {
    name: "OpenAI",
    endpoint: "https://api.openai.com/v1/chat/completions",
    requestHeaders: STANDARD_HEADERS,
  },
  {
    name: "Anthropic",
    endpoint: "https://api.anthropic.com/v1/messages",
    requestHeaders: ANTHROPIC_HEADERS,
  },
  {
    name: "Google Gemini",
    endpoint: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    requestHeaders: STANDARD_HEADERS,
  },
  {
    name: "Mistral",
    endpoint: "https://api.mistral.ai/v1/chat/completions",
    requestHeaders: STANDARD_HEADERS,
  },
  {
    name: "DeepSeek",
    endpoint: "https://api.deepseek.com/chat/completions",
    requestHeaders: STANDARD_HEADERS,
  },
  {
    name: "xAI",
    endpoint: "https://api.x.ai/v1/chat/completions",
    requestHeaders: STANDARD_HEADERS,
  },
  {
    name: "Groq",
    endpoint: "https://api.groq.com/openai/v1/chat/completions",
    requestHeaders: STANDARD_HEADERS,
  },
  {
    name: "Together",
    endpoint: "https://api.together.xyz/v1/chat/completions",
    requestHeaders: STANDARD_HEADERS,
  },
  {
    name: "Fireworks",
    endpoint: "https://api.fireworks.ai/inference/v1/chat/completions",
    requestHeaders: STANDARD_HEADERS,
  },
  {
    name: "Cerebras",
    endpoint: "https://api.cerebras.ai/v1/chat/completions",
    requestHeaders: STANDARD_HEADERS,
  },
  {
    name: "Perplexity",
    endpoint: "https://api.perplexity.ai/chat/completions",
    requestHeaders: STANDARD_HEADERS,
  },
  {
    name: "Ollama (local)",
    endpoint: "http://localhost:11434/v1/chat/completions",
    requestHeaders: STANDARD_HEADERS,
    local: true,
  },
  {
    name: "LM Studio (local)",
    endpoint: "http://localhost:1234/v1/chat/completions",
    requestHeaders: STANDARD_HEADERS,
    local: true,
  },
];

function splitHeaderTokens(value: string | null): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Checks whether an `Access-Control-Allow-Origin` header permits the given origin
 * for an unauthenticated / credential-less fetch (`*` or exact origin match).
 */
export function originAllowed(allowOrigin: string | null, origin: string = ORIGIN): boolean {
  if (!allowOrigin) return false;
  const trimmed = allowOrigin.trim();
  return trimmed === "*" || trimmed.toLowerCase() === origin.toLowerCase();
}

/**
 * Checks whether `Access-Control-Allow-Methods` permits POST.
 */
export function methodAllowed(allowMethods: string | null, method = "POST"): boolean {
  if (!allowMethods) return false;
  const tokens = splitHeaderTokens(allowMethods);
  return tokens.includes("*") || tokens.includes(method.toLowerCase());
}

/**
 * Checks whether `Access-Control-Allow-Headers` permits all requested headers.
 * Per the WHATWG Fetch spec (CORS-preflight fetch), a wildcard `*` in
 * `Access-Control-Allow-Headers` covers non-wildcard request headers EXCEPT
 * `Authorization`, which must be explicitly listed by name in `Access-Control-Allow-Headers`.
 */
export function headersAllowed(
  allowHeaders: string | null,
  requestedHeaders: readonly string[],
): { allowed: boolean; wildcardOnlyForAuth: boolean } {
  if (!allowHeaders) return { allowed: false, wildcardOnlyForAuth: false };
  const tokens = splitHeaderTokens(allowHeaders);
  const hasWildcard = tokens.includes("*");
  const allMatched = requestedHeaders.every((h) => hasWildcard || tokens.includes(h.toLowerCase()));
  const needsAuth = requestedHeaders.some((h) => h.toLowerCase() === "authorization");
  const explicitAuth = tokens.includes("authorization");
  const wildcardOnlyForAuth = needsAuth && hasWildcard && !explicitAuth;
  return { allowed: allMatched && !wildcardOnlyForAuth, wildcardOnlyForAuth };
}

export function extractPreflightResult(res: Response): PreflightResult {
  return {
    status: res.status,
    allowOrigin: res.headers.get("access-control-allow-origin"),
    allowMethods: res.headers.get("access-control-allow-methods"),
    allowHeaders: res.headers.get("access-control-allow-headers"),
    allowCredentials: res.headers.get("access-control-allow-credentials"),
    maxAge: res.headers.get("access-control-max-age"),
  };
}

export function extractPostProbeResult(res: Response): PostProbeResult {
  return {
    status: res.status,
    allowOrigin: res.headers.get("access-control-allow-origin"),
  };
}

/**
 * Pure function that parses preflight and POST probe results into a structured assessment and verdict.
 */
export function evaluateCors(
  spec: ProviderSpec,
  preflight: PreflightResult | null,
  post: PostProbeResult | null,
  errorNote?: string,
  origin: string = ORIGIN,
): ProviderAssessment {
  if (!preflight || !post) {
    return {
      provider: spec.name,
      endpoint: spec.endpoint,
      preflightStatus: preflight?.status ?? null,
      allowsOrigin: false,
      allowsAuthHeader: false,
      readableErrors: false,
      verdict: "unknown",
      note: errorNote ?? "Not reachable",
      ...(preflight ? { preflight } : {}),
      ...(post ? { post } : {}),
    };
  }

  const preflightOk = preflight.status >= 200 && preflight.status < 300;
  const allowsOrigin = originAllowed(preflight.allowOrigin, origin);
  const allowsPost = methodAllowed(preflight.allowMethods, "POST");
  const hdrCheck = headersAllowed(preflight.allowHeaders, spec.requestHeaders);
  const allowsAuthHeader = hdrCheck.allowed;
  const readableErrors = originAllowed(post.allowOrigin, origin);

  const notes: string[] = [];
  if (preflight.allowOrigin) {
    notes.push(`ACAO: ${preflight.allowOrigin}`);
  } else {
    notes.push("no ACAO on OPTIONS");
  }
  if (hdrCheck.wildcardOnlyForAuth) {
    notes.push("ACAH: * (Fetch spec requires explicit 'Authorization' in ACAH, not just '*')");
  } else if (!allowsAuthHeader) {
    notes.push(`ACAH: ${preflight.allowHeaders ?? "none"}`);
  }
  if (!allowsPost && allowsOrigin) {
    notes.push(`ACAM: ${preflight.allowMethods ?? "none"}`);
  }
  if (preflight.allowCredentials === "true" && preflight.allowOrigin === "*") {
    notes.push("ACAC: true with ACAO: *");
  }
  notes.push(
    `POST -> ${post.status} (${readableErrors ? `ACAO: ${post.allowOrigin}` : "no ACAO, error unreadable"})`,
  );
  if (errorNote) {
    notes.push(errorNote);
  }

  const verdict: Verdict =
    preflightOk && allowsOrigin && allowsPost && allowsAuthHeader ? "direct" : "needs relay";

  return {
    provider: spec.name,
    endpoint: spec.endpoint,
    preflightStatus: preflight.status,
    allowsOrigin,
    allowsAuthHeader,
    readableErrors,
    verdict,
    note: notes.join("; "),
    preflight,
    post,
  };
}

/**
 * Formats assessments as a Markdown table.
 */
export function formatMarkdownTable(results: readonly ProviderAssessment[]): string {
  const header = [
    "| Provider | Endpoint | Preflight status | Allows our origin | Allows Authorization header | Readable error responses | Verdict | Note |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  const rows = results.map((r) => {
    const status = r.preflightStatus !== null ? String(r.preflightStatus) : "—";
    const origin = r.verdict === "unknown" ? "—" : r.allowsOrigin ? "Yes" : "No";
    const auth = r.verdict === "unknown" ? "—" : r.allowsAuthHeader ? "Yes" : "No";
    const errors = r.verdict === "unknown" ? "—" : r.readableErrors ? "Yes" : "No";
    return `| ${r.provider} | \`${r.endpoint}\` | ${status} | ${origin} | ${auth} | ${errors} | **${r.verdict}** | ${r.note} |`;
  });
  return [...header, ...rows].join("\n");
}

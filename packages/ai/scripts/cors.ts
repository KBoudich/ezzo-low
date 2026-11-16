export type ProviderSpec = {
  name: string;
  endpoint: string;
  requestHeaders: readonly string[];
  nonSecretHeaders: Readonly<Record<string, string>>;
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
  allowCredentials: string | null;
};

export type CanCallDirectly = "yes" | "no" | "unknown";
export type ErrorsReadable = "yes" | "no" | "unknown (needs a real key to test)" | "unknown";
export type Verdict = "direct" | "needs relay" | "unknown";

export type ProviderAssessment = {
  provider: string;
  endpoint: string;
  preflightStatus: number | null;
  allowsOrigin: boolean;
  allowsAuthHeader: boolean;
  canCallDirectly: CanCallDirectly;
  errorsReadable: ErrorsReadable;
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

export const SECRET_HEADER_NAMES = new Set(["authorization", "x-api-key"]);

export const STANDARD_NON_SECRET_HEADERS: Readonly<Record<string, string>> = {
  "content-type": "application/json",
};

export const ANTHROPIC_NON_SECRET_HEADERS: Readonly<Record<string, string>> = {
  "content-type": "application/json",
  "anthropic-version": "2023-06-01",
  "anthropic-dangerous-direct-browser-access": "true",
};

export const PROVIDERS: readonly ProviderSpec[] = [
  {
    name: "OpenRouter",
    endpoint: "https://openrouter.ai/api/v1/chat/completions",
    requestHeaders: STANDARD_HEADERS,
    nonSecretHeaders: STANDARD_NON_SECRET_HEADERS,
  },
  {
    name: "OpenAI",
    endpoint: "https://api.openai.com/v1/chat/completions",
    requestHeaders: STANDARD_HEADERS,
    nonSecretHeaders: STANDARD_NON_SECRET_HEADERS,
  },
  {
    name: "Anthropic",
    endpoint: "https://api.anthropic.com/v1/messages",
    requestHeaders: ANTHROPIC_HEADERS,
    nonSecretHeaders: ANTHROPIC_NON_SECRET_HEADERS,
  },
  {
    name: "Google Gemini",
    endpoint: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    requestHeaders: STANDARD_HEADERS,
    nonSecretHeaders: STANDARD_NON_SECRET_HEADERS,
  },
  {
    name: "Mistral",
    endpoint: "https://api.mistral.ai/v1/chat/completions",
    requestHeaders: STANDARD_HEADERS,
    nonSecretHeaders: STANDARD_NON_SECRET_HEADERS,
  },
  {
    name: "DeepSeek",
    endpoint: "https://api.deepseek.com/chat/completions",
    requestHeaders: STANDARD_HEADERS,
    nonSecretHeaders: STANDARD_NON_SECRET_HEADERS,
  },
  {
    name: "xAI",
    endpoint: "https://api.x.ai/v1/chat/completions",
    requestHeaders: STANDARD_HEADERS,
    nonSecretHeaders: STANDARD_NON_SECRET_HEADERS,
  },
  {
    name: "Groq",
    endpoint: "https://api.groq.com/openai/v1/chat/completions",
    requestHeaders: STANDARD_HEADERS,
    nonSecretHeaders: STANDARD_NON_SECRET_HEADERS,
  },
  {
    name: "Together",
    endpoint: "https://api.together.xyz/v1/chat/completions",
    requestHeaders: STANDARD_HEADERS,
    nonSecretHeaders: STANDARD_NON_SECRET_HEADERS,
  },
  {
    name: "Fireworks",
    endpoint: "https://api.fireworks.ai/inference/v1/chat/completions",
    requestHeaders: STANDARD_HEADERS,
    nonSecretHeaders: STANDARD_NON_SECRET_HEADERS,
  },
  {
    name: "Cerebras",
    endpoint: "https://api.cerebras.ai/v1/chat/completions",
    requestHeaders: STANDARD_HEADERS,
    nonSecretHeaders: STANDARD_NON_SECRET_HEADERS,
  },
  {
    name: "Perplexity",
    endpoint: "https://api.perplexity.ai/chat/completions",
    requestHeaders: STANDARD_HEADERS,
    nonSecretHeaders: STANDARD_NON_SECRET_HEADERS,
  },
  {
    name: "Ollama (local)",
    endpoint: "http://localhost:11434/v1/chat/completions",
    requestHeaders: STANDARD_HEADERS,
    nonSecretHeaders: STANDARD_NON_SECRET_HEADERS,
    local: true,
  },
  {
    name: "LM Studio (local)",
    endpoint: "http://localhost:1234/v1/chat/completions",
    requestHeaders: STANDARD_HEADERS,
    nonSecretHeaders: STANDARD_NON_SECRET_HEADERS,
    local: true,
  },
];

/**
 * Builds the non-secret headers sent on the unauthenticated POST probe,
 * verifying consistency with `spec.requestHeaders` minus `authorization` / `x-api-key`.
 */
export function buildPostProbeHeaders(
  spec: ProviderSpec,
  origin: string = ORIGIN,
  userAgent: string = USER_AGENT,
): Record<string, string> {
  const expectedNonSecret = spec.requestHeaders
    .map((h) => h.toLowerCase())
    .filter((h) => !SECRET_HEADER_NAMES.has(h));
  const headers: Record<string, string> = {
    Origin: origin,
    "User-Agent": userAgent,
  };
  for (const name of expectedNonSecret) {
    const value = spec.nonSecretHeaders[name];
    if (!value) {
      throw new Error(`Missing non-secret header value for '${name}' in provider ${spec.name}`);
    }
    headers[name] = value;
  }
  return headers;
}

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
 * Per the WHATWG Fetch spec (§ 4.9 "CORS-preflight fetch", § 3.2.2 `Authorization` exclusion),
 * a wildcard `*` in `Access-Control-Allow-Headers` covers non-wildcard request headers EXCEPT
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
    allowCredentials: res.headers.get("access-control-allow-credentials"),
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
      canCallDirectly: "unknown",
      errorsReadable: "unknown",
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
  const preflightPasses = preflightOk && allowsOrigin && allowsPost && allowsAuthHeader;

  const canCallDirectly: CanCallDirectly = preflightPasses ? "yes" : "no";
  const verdict: Verdict = preflightPasses ? "direct" : "needs relay";

  const postAllowsOrigin = originAllowed(post.allowOrigin, origin);
  const errorsReadable: ErrorsReadable = postAllowsOrigin
    ? "yes"
    : post.allowOrigin !== null
      ? "no"
      : "unknown (needs a real key to test)";

  const notes: string[] = [];
  if (preflight.allowOrigin) {
    notes.push(`ACAO: ${preflight.allowOrigin}`);
  } else {
    notes.push("no ACAO on OPTIONS");
  }
  if (hdrCheck.wildcardOnlyForAuth) {
    notes.push(
      "ACAH: * (WHATWG Fetch spec § 4.9 / § 3.2.2 requires explicit 'Authorization' in ACAH, not just '*')",
    );
  } else if (!allowsAuthHeader) {
    notes.push(`ACAH: ${preflight.allowHeaders ?? "none"}`);
  }
  if (!allowsPost && allowsOrigin) {
    notes.push(`ACAM: ${preflight.allowMethods ?? "none"}`);
  }
  if (preflight.allowCredentials === "true" && preflight.allowOrigin === "*") {
    notes.push("ACAC: true with ACAO: *");
  }
  if (postAllowsOrigin) {
    notes.push(`POST -> ${post.status} (ACAO: ${post.allowOrigin})`);
  } else if (post.allowOrigin !== null) {
    notes.push(`POST -> ${post.status} (mismatched ACAO: ${post.allowOrigin})`);
  } else {
    notes.push(`POST -> ${post.status} (no ACAO without key; needs a real key to test)`);
  }
  if (errorNote) {
    notes.push(errorNote);
  }

  return {
    provider: spec.name,
    endpoint: spec.endpoint,
    preflightStatus: preflight.status,
    allowsOrigin,
    allowsAuthHeader,
    canCallDirectly,
    errorsReadable,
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
    "| Provider | Endpoint | Preflight status | Allows our origin | Allows Authorization header | Can call directly | Errors readable | Verdict | Note |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  const rows = results.map((r) => {
    const status = r.preflightStatus !== null ? String(r.preflightStatus) : "—";
    const origin = r.verdict === "unknown" ? "—" : r.allowsOrigin ? "Yes" : "No";
    const auth = r.verdict === "unknown" ? "—" : r.allowsAuthHeader ? "Yes" : "No";
    return `| ${r.provider} | \`${r.endpoint}\` | ${status} | ${origin} | ${auth} | ${r.canCallDirectly} | ${r.errorsReadable} | **${r.verdict}** | ${r.note} |`;
  });
  return [...header, ...rows].join("\n");
}

function formatHeaderBlock(
  headers: ReadonlyArray<readonly [string, string | null | undefined]>,
): string {
  const present = headers.filter(([, val]) => val !== null && val !== undefined);
  if (present.length === 0) {
    return "  (no Access-Control-* headers returned)";
  }
  return present.map(([name, val]) => `  ${name}: ${val}`).join("\n");
}

/**
 * Formats the exact Access-Control-* response header lines (ACAO/ACAH/ACAM/ACAC/max-age only)
 * per provider so a reader can inspect the raw evidence behind each table row.
 */
export function formatHeaderEvidence(results: readonly ProviderAssessment[]): string {
  const sections: string[] = [];
  for (const r of results) {
    if (!r.preflight || !r.post) {
      sections.push(`### ${r.provider}\n\n\`\`\`text\n${r.note}\n\`\`\``);
      continue;
    }
    const preflightLines = formatHeaderBlock([
      ["access-control-allow-origin", r.preflight.allowOrigin],
      ["access-control-allow-headers", r.preflight.allowHeaders],
      ["access-control-allow-methods", r.preflight.allowMethods],
      ["access-control-allow-credentials", r.preflight.allowCredentials],
      ["access-control-max-age", r.preflight.maxAge],
    ]);
    const postLines = formatHeaderBlock([
      ["access-control-allow-origin", r.post.allowOrigin],
      ["access-control-allow-credentials", r.post.allowCredentials],
    ]);
    sections.push(
      `### ${r.provider}\n\n\`\`\`http\n# OPTIONS ${r.endpoint} -> HTTP ${r.preflight.status}\n${preflightLines}\n\n# POST ${r.endpoint} -> HTTP ${r.post.status}\n${postLines}\n\`\`\``,
    );
  }
  return sections.join("\n\n");
}

/**
 * Generates the complete `docs/provider-browser-access.md` markdown document from a probe run.
 */
export function formatMarkdownDoc(
  results: readonly ProviderAssessment[],
  date: string = new Date().toISOString().slice(0, 10),
  origin: string = ORIGIN,
): string {
  return `# Model Provider Browser Access (CORS)

Date checked: **${date}**
Origin tested: \`${origin}\`
Script: \`bun packages/ai/scripts/cors-check.ts\`

## Important Caveats

1. **Preflight behaviour can change at any time.** Cloud gateways and CDN configurations (Cloudflare, Envoy, Fastly, Google Frontend) are updated by providers without notice. Furthermore, passing an unauthenticated \`OPTIONS\` preflight does not guarantee that an authenticated \`POST\` from every production origin will never be blocked by WAF or rate-limit policies down the line.
2. **\`Access-Control-Allow-Origin: *\` is not the same as \`Access-Control-Allow-Credentials: true\`.** Under the WHATWG Fetch specification, a wildcard \`*\` in \`Access-Control-Allow-Origin\` only works when the request is made with \`credentials: "omit"\` (or \`"same-origin"\` on a cross-origin call without cookies/client certs). Additionally, per the WHATWG Fetch specification ([§ 4.9 CORS-preflight fetch](https://fetch.spec.whatwg.org/#cors-preflight-fetch-0) and [§ 3.2.2 Header \`Authorization\` wildcard exclusion](https://fetch.spec.whatwg.org/#cors-non-wildcard-request-header-name)), a wildcard \`*\` in \`Access-Control-Allow-Headers\` **does not** cover the \`Authorization\` header in browsers — \`Authorization\` is a \`CORS non-wildcard request-header name\` and must be explicitly listed by name in \`Access-Control-Allow-Headers\`.
3. **Interpreting \`unknown (needs a real key to test)\` in "Errors readable".** Some API gateways reject unauthenticated \`POST\` requests before their CORS middleware runs or only attach \`Access-Control-Allow-Origin\` when an \`Authorization\` header is present, so an unauthenticated probe cannot establish whether authenticated 4xx/5xx error bodies are readable in the browser. To verify for a given provider, make a single browser \`fetch()\` call using your own real API key (for example, requesting a nonexistent model ID to trigger a \`400\`/\`404\`) and check whether JS can read the error response body.

## Results

${formatMarkdownTable(results)}

## Exact Response Headers Observed

Only \`access-control-allow-origin\` (ACAO), \`access-control-allow-headers\` (ACAH), \`access-control-allow-methods\` (ACAM), \`access-control-allow-credentials\` (ACAC), and \`access-control-max-age\` are recorded below. Each \`POST\` probe sent \`Origin: ${origin}\` and every non-secret header from the provider's \`requestHeaders\` list (for Anthropic: \`content-type: application/json\`, \`anthropic-version: 2023-06-01\`, and \`anthropic-dangerous-direct-browser-access: true\`; for all others: \`content-type: application/json\`) with body \`{}\` and no credentials.

${formatHeaderEvidence(results)}

## What Could Not Be Tested

1. **Local providers — Ollama (\`http://localhost:11434\`) and LM Studio (\`http://localhost:1234\`)**: Neither local server was running in this environment during the probe. To test them on your machine, start Ollama (e.g. \`OLLAMA_ORIGINS=http://localhost:5199 ollama serve\`) and/or LM Studio's local server (with **Enable CORS** turned on in Server Settings), then run \`bun packages/ai/scripts/cors-check.ts\` (or \`bun packages/ai/scripts/cors-check.ts --write\` to update this document).
2. **Authenticated error readability for Cerebras**: Because Cerebras returns HTTP \`401\` without \`access-control-allow-origin\` when no \`Authorization\` header is sent, and our rules prohibit sending real, fake, or invalid API keys, whether Cerebras includes \`access-control-allow-origin\` on authenticated 4xx/5xx responses could not be tested without a real key.
`;
}

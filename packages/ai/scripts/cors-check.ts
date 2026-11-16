import {
  evaluateCors,
  extractPostProbeResult,
  extractPreflightResult,
  formatMarkdownTable,
  ORIGIN,
  PROVIDERS,
  type ProviderAssessment,
  type ProviderSpec,
  USER_AGENT,
} from "../src/cors";

/**
 * Checks which model providers allow direct browser calls (CORS preflight + readable error response).
 * Run with: `bun packages/ai/scripts/cors-check.ts`
 *
 * Rules:
 * - Never sends an API key or any secret.
 * - Sends at most one OPTIONS preflight and one unauthenticated POST per provider.
 */
async function checkProvider(spec: ProviderSpec): Promise<ProviderAssessment> {
  try {
    const preflightRes = await fetch(spec.endpoint, {
      method: "OPTIONS",
      headers: {
        Origin: ORIGIN,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": spec.requestHeaders.join(", "),
        "User-Agent": USER_AGENT,
      },
    });
    const preflight = extractPreflightResult(preflightRes);

    const postRes = await fetch(spec.endpoint, {
      method: "POST",
      headers: {
        Origin: ORIGIN,
        "Content-Type": "application/json",
        "User-Agent": USER_AGENT,
      },
      body: "{}",
    });
    const post = extractPostProbeResult(postRes);

    return evaluateCors(spec, preflight, post);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const note = spec.local ? "Skipped (local server not running)" : `Request failed: ${msg}`;
    return evaluateCors(spec, null, null, note);
  }
}

async function main() {
  const results: ProviderAssessment[] = [];
  for (const spec of PROVIDERS) {
    results.push(await checkProvider(spec));
  }
  console.log(`Date: ${new Date().toISOString().slice(0, 10)}`);
  console.log(`Origin: ${ORIGIN}\n`);
  console.log(formatMarkdownTable(results));
}

if (import.meta.main) {
  await main();
}

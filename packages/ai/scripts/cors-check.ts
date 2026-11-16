import { resolve } from "node:path";
import {
  buildPostProbeHeaders,
  evaluateCors,
  extractPostProbeResult,
  extractPreflightResult,
  formatMarkdownDoc,
  ORIGIN,
  PROVIDERS,
  type ProviderAssessment,
  type ProviderSpec,
  USER_AGENT,
} from "./cors";

/**
 * Checks which model providers allow direct browser calls (CORS preflight + readable error response).
 * Run with: `bun packages/ai/scripts/cors-check.ts` (or `--write` to regenerate `docs/provider-browser-access.md`).
 *
 * Rules:
 * - Never sends an API key or any secret.
 * - Sends at most one OPTIONS preflight and one unauthenticated POST per provider.
 * - The POST probe sends every non-secret header the real client sends for that provider.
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
      headers: buildPostProbeHeaders(spec, ORIGIN, USER_AGENT),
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
  const doc = formatMarkdownDoc(results);
  if (process.argv.includes("--write")) {
    const docPath = resolve(import.meta.dir, "../../../docs/provider-browser-access.md");
    await Bun.write(docPath, doc);
    console.error(`Wrote ${docPath}`);
  } else {
    console.log(doc);
  }
}

if (import.meta.main) {
  await main();
}

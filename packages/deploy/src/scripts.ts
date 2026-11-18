import {
  GIT_REF_PATTERN,
  GIT_SHA_PATTERN,
  GITHUB_REPOSITORY_PATTERN,
  MAX_STATE_EXPORT_GZIP_BYTES,
  POSITIVE_DECIMAL_INT_PATTERN,
  REPO_PART_PATTERN,
  REPORT_RESULTS,
  STATE_EXPORT_TIMEOUT_MS,
  UTC_ISO_TIMESTAMP_PATTERN,
} from "./payload";
import {
  PREVIEW_MAX_REMOVE_TRIES,
  PREVIEW_PREFIX,
  PREVIEW_REMOVE_RETRY_MS,
  PREVIEW_TTL_MS,
} from "./preview";
import { STAGE_PATTERN, WORKFLOW_ACTIONS } from "./stage";

/**
 * Returns the source of `.github/scripts/report.mjs`.
 *
 * The generated script is plain Node 22 ESM with zero external dependencies.
 * It validates required workflow environment variables (failing closed with a plain warning
 * if any is missing or malformed), requests a GitHub Actions OIDC token whose audience is the
 * origin of `PLATFORM_REPORT_URL` (only when that variable is set), gathers `.sst/outputs.json` and a gzip+base64-encoded
 * `sst state export` snapshot (capped at `MAX_STATE_EXPORT_GZIP_BYTES` compressed bytes with its
 * own `STATE_EXPORT_TIMEOUT_MS` timeout), writes a `ReportPayload` JSON file (`ezzo-report.json`,
 * or `REPORT_OUT_PATH`) that the workflow uploads as an artifact, and, when `PLATFORM_REPORT_URL`
 * is set, also POSTs it there.
 *
 * Security & reliability invariants enforced by the script:
 * - Fails closed when `DEPLOY_STAGE`, `DEPLOY_ACTION`, `GITHUB_REPOSITORY`, `GITHUB_RUN_ID`,
 *   `GITHUB_RUN_ATTEMPT`, `GITHUB_SHA`, or `GITHUB_REF` is missing or malformed: prints one plain
 *   warning naming only the variable (never echoing the rejected value) and sends nothing rather
 *   than inventing fallback values.
 * - Validates `DEPLOY_STARTED_AT` when set against the shared UTC ISO-8601 timestamp format;
 *   if malformed, omits `startedAt` with a plain warning naming `DEPLOY_STARTED_AT` while still
 *   sending the report.
 * - Regex sources are interpolated directly from the exported constants in `src/payload.ts` and
 *   `src/stage.ts` so `report.mjs` and `ReportPayload` cannot drift apart.
 * - Neither `ACTIONS_ID_TOKEN_REQUEST_TOKEN` nor the issued OIDC JWT (nor any segment of it)
 *   is ever printed, even if a server error response echoes the `Authorization` header back.
 * - Retries transient network errors and HTTP 408/429/5xx responses with exponential backoff
 *   within a bounded deadline, then prints a plain warning and exits `0` so reporting issues
 *   never turn a successful deploy red.
 */
export function reportScriptSource(): string {
  const validResultsJson = JSON.stringify(REPORT_RESULTS);
  const validActionsJson = JSON.stringify(WORKFLOW_ACTIONS);
  return `#!/usr/bin/env node
// .github/scripts/report.mjs
// Plain Node 22 ESM script (zero dependencies) that reports deploy status, SST outputs,
// and a gzip-compressed \`sst state export\` snapshot back to the ezzo-low platform API,
// authenticating with a GitHub Actions OIDC token scoped to the report URL's origin.

import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { delimiter, resolve } from "node:path";
import { gzipSync } from "node:zlib";

// Maximum gzip-compressed byte size for \`sst state export\` (256 KiB = 262,144 bytes).
// Base64 encoding expands 256 KiB to ~349 KiB in the JSON body, keeping the request well
// within typical 1 MiB–6 MiB serverless payload caps while holding several megabytes of
// uncompressed Pulumi/SST JSON state without ever truncating JSON.
const DEFAULT_MAX_STATE_GZIP_BYTES = ${MAX_STATE_EXPORT_GZIP_BYTES};

// \`sst state export\` must start up the SST CLI and read state from the backend, which can
// take tens of seconds on a cold runner. Give it its own 60-second timeout independent of
// the HTTP retry deadline for OIDC token acquisition and report delivery.
const STATE_EXPORT_TIMEOUT_MS = ${STATE_EXPORT_TIMEOUT_MS};

const DEFAULT_MAX_DURATION_MS = 15_000;
const DEFAULT_INITIAL_BACKOFF_MS = 400;
const MAX_ATTEMPTS = 4;

// Validation patterns interpolated from src/payload.ts and src/stage.ts so this script and
// the platform's ReportPayload schema enforce identical rules and cannot drift apart.
const VALID_RESULTS = new Set(${validResultsJson});
const VALID_ACTIONS = new Set(${validActionsJson});
const STAGE_PATTERN = new RegExp(${JSON.stringify(STAGE_PATTERN.source)});
const POSITIVE_DECIMAL_INT_PATTERN = new RegExp(${JSON.stringify(POSITIVE_DECIMAL_INT_PATTERN.source)});
const GIT_SHA_PATTERN = new RegExp(${JSON.stringify(GIT_SHA_PATTERN.source)});
const GITHUB_REPOSITORY_PATTERN = new RegExp(${JSON.stringify(GITHUB_REPOSITORY_PATTERN.source)});
const REPO_PART_PATTERN = new RegExp(${JSON.stringify(REPO_PART_PATTERN.source)});
const GIT_REF_PATTERN = new RegExp(${JSON.stringify(GIT_REF_PATTERN.source)});
const UTC_ISO_TIMESTAMP_PATTERN = new RegExp(${JSON.stringify(UTC_ISO_TIMESTAMP_PATTERN.source)});

function isValidUtcIsoTimestamp(value) {
  if (!UTC_ISO_TIMESTAMP_PATTERN.test(value)) {
    return false;
  }
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) {
    return false;
  }
  const datePart = value.slice(0, 10);
  return new Date(ms).toISOString().slice(0, 10) === datePart;
}

/**
 * Replaces every known secret or token fragment in \`text\` with \`[REDACTED]\`
 * so credentials can never leak into workflow logs or warnings.
 */
function redactSecrets(text, secrets) {
  let safe = String(text ?? "");
  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length > 0) {
      safe = safe.split(secret).join("[REDACTED]");
      for (const part of secret.split(".")) {
        if (part.length >= 8) {
          safe = safe.split(part).join("[REDACTED]");
        }
      }
    }
  }
  return safe;
}

function warnSafely(message, secrets) {
  const clean = redactSecrets(message, secrets).replace(/\\r?\\n/g, " ");
  console.warn(\`::warning title=Deploy report skipped::\${clean}\`);
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

/**
 * Reads \`.sst/outputs.json\` if present and coerces every value to a string
 * so it matches \`ReportPayload.outputs\` (\`Record<string, string>\`).
 */
async function readSstOutputs(outputsPath) {
  try {
    const raw = await readFile(outputsPath, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const result = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (value === undefined || value === null) continue;
      result[key] = typeof value === "string" ? value : JSON.stringify(value);
    }
    return result;
  } catch {
    return {};
  }
}

/**
 * Runs \`sst state export --stage <stage>\` with \`node_modules/.bin\` on PATH,
 * compresses the full output with gzip, and base64-encodes it.
 * Never truncates JSON: if the compressed size exceeds \`maxGzipBytes\`, omits the state
 * and returns \`stateExportSkipped: "too_large"\`.
 */
function exportSstState(stage, maxGzipBytes, timeoutMs, secrets) {
  return new Promise((resolveState) => {
    const localBin = resolve(process.cwd(), "node_modules", ".bin");
    const envPath = process.env.PATH ? \`\${localBin}\${delimiter}\${process.env.PATH}\` : localBin;

    let child;
    try {
      child = spawn("sst", ["state", "export", "--stage", stage], {
        env: { ...process.env, PATH: envPath },
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      resolveState({ stateExportSkipped: "failed" });
      return;
    }

    const chunks = [];
    let settled = false;

    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveState(value);
    };

    const timer = setTimeout(() => {
      try {
        child.stdout?.destroy();
        child.kill("SIGKILL");
        child.unref();
      } catch {
        // Ignore kill errors when process already exited.
      }
      finish({ stateExportSkipped: "timeout" });
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      chunks.push(buf);
    });

    child.on("error", () => {
      finish({ stateExportSkipped: "failed" });
    });

    child.on("close", (code) => {
      if (code !== 0) {
        finish({ stateExportSkipped: "failed" });
        return;
      }
      const combined = Buffer.concat(chunks);
      if (combined.byteLength === 0) {
        finish({ stateExportSkipped: "failed" });
        return;
      }
      const stateExportBytes = combined.byteLength;
      let compressed;
      try {
        compressed = gzipSync(combined);
      } catch {
        finish({ stateExportBytes, stateExportSkipped: "failed" });
        return;
      }
      if (compressed.byteLength > maxGzipBytes) {
        warnSafely(
          \`Compressed sst state export (\${compressed.byteLength} bytes) exceeds cap of \${maxGzipBytes} bytes; omitting state from report.\`,
          secrets,
        );
        finish({ stateExportBytes, stateExportSkipped: "too_large" });
        return;
      }
      finish({
        stateExportGzipBase64: compressed.toString("base64"),
        stateExportBytes,
      });
    });
  });
}

/**
 * Fetches a body with bounded retries and exponential backoff on network errors
 * and transient HTTP statuses (408, 429, 5xx).
 */
async function fetchWithRetry(url, init, options) {
  const { deadlineMs, initialBackoffMs, secrets } = options;
  let backoffMs = initialBackoffMs;
  let lastError = "Request failed";

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const remainingMs = deadlineMs - Date.now();
    if (remainingMs <= 0) {
      throw new Error(\`Timed out after \${attempt - 1} attempt(s): \${lastError}\`);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remainingMs);
    try {
      const response = await fetch(url, { ...init, signal: controller.signal });
      clearTimeout(timer);

      if (response.ok) {
        return response;
      }

      const status = response.status;
      lastError = \`HTTP \${status}\`;
      const isTransient = status === 408 || status === 429 || status >= 500;
      if (!isTransient || attempt === MAX_ATTEMPTS) {
        throw new Error(\`Server responded with HTTP \${status}\`);
      }
    } catch (err) {
      clearTimeout(timer);
      const rawMessage = err instanceof Error ? err.message : String(err);
      lastError = redactSecrets(rawMessage, secrets);
      if (attempt === MAX_ATTEMPTS || rawMessage.startsWith("Server responded with HTTP 4")) {
        throw new Error(lastError);
      }
    }

    const waitMs = Math.min(backoffMs, Math.max(0, deadlineMs - Date.now()));
    if (waitMs <= 0) {
      throw new Error(\`Timed out after \${attempt} attempt(s): \${lastError}\`);
    }
    await sleep(waitMs);
    backoffMs *= 2;
  }

  throw new Error(lastError);
}

/**
 * Requests an OIDC token from GitHub Actions' local token service.
 * GitHub's \`ACTIONS_ID_TOKEN_REQUEST_URL\` already includes \`?api-version=2.0\`
 * in production, so we append \`audience\` via \`URL.searchParams\` rather than string
 * concatenation (https://docs.github.com/en/actions/security-for-github-actions/security-hardening-your-deployments/about-security-hardening-with-openid-connect).
 */
async function requestOidcToken(requestUrl, requestToken, audience, options) {
  const url = new URL(requestUrl);
  url.searchParams.set("audience", audience);

  const response = await fetchWithRetry(
    url.toString(),
    {
      method: "GET",
      headers: {
        Authorization: \`Bearer \${requestToken}\`,
        Accept: "application/json; api-version=2.0",
      },
    },
    options,
  );

  const data = await response.json();
  if (!data || typeof data.value !== "string" || data.value.length === 0) {
    throw new Error("OIDC token endpoint returned an empty token value.");
  }
  return data.value;
}

async function main() {
  const secrets = [];
  const requestToken = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN ?? "";
  if (requestToken) secrets.push(requestToken);

  try {
    // The report is always written to a file, which the workflow uploads as an artifact for ezzo-low
    // to fetch. Pushing it to a platform address as well is optional: it needs PLATFORM_REPORT_URL.
    const reportUrlRaw = process.env.PLATFORM_REPORT_URL ?? "";
    let reportUrl;
    if (reportUrlRaw) {
      try {
        reportUrl = new URL(reportUrlRaw);
      } catch {
        warnSafely("PLATFORM_REPORT_URL is not a valid URL; the report is only saved as a file.", secrets);
      }
    }

    // Fail closed on required workflow and GitHub environment variables: never invent defaults
    // such as stage="production" or repo="unknown/unknown" that could report a deploy that
    // never happened.
    const stage = process.env.DEPLOY_STAGE ?? "";
    if (!STAGE_PATTERN.test(stage)) {
      warnSafely("DEPLOY_STAGE is missing or malformed; skipping deploy report.", secrets);
      return;
    }

    const action = process.env.DEPLOY_ACTION ?? "";
    if (!VALID_ACTIONS.has(action)) {
      warnSafely("DEPLOY_ACTION is missing or malformed; skipping deploy report.", secrets);
      return;
    }

    const repoFull = process.env.GITHUB_REPOSITORY ?? "";
    if (!GITHUB_REPOSITORY_PATTERN.test(repoFull)) {
      warnSafely("GITHUB_REPOSITORY is missing or malformed; skipping deploy report.", secrets);
      return;
    }
    const slashIndex = repoFull.indexOf("/");
    const owner = repoFull.slice(0, slashIndex);
    const name = repoFull.slice(slashIndex + 1);
    if (!REPO_PART_PATTERN.test(owner) || !REPO_PART_PATTERN.test(name)) {
      warnSafely("GITHUB_REPOSITORY is missing or malformed; skipping deploy report.", secrets);
      return;
    }

    const runIdRaw = process.env.GITHUB_RUN_ID ?? "";
    const runIdParsed = POSITIVE_DECIMAL_INT_PATTERN.test(runIdRaw)
      ? Number.parseInt(runIdRaw, 10)
      : NaN;
    if (!Number.isSafeInteger(runIdParsed) || runIdParsed <= 0) {
      warnSafely("GITHUB_RUN_ID is missing or malformed; skipping deploy report.", secrets);
      return;
    }
    const runId = runIdParsed;

    const runAttemptRaw = process.env.GITHUB_RUN_ATTEMPT ?? "";
    const runAttemptParsed = POSITIVE_DECIMAL_INT_PATTERN.test(runAttemptRaw)
      ? Number.parseInt(runAttemptRaw, 10)
      : NaN;
    if (!Number.isSafeInteger(runAttemptParsed) || runAttemptParsed <= 0) {
      warnSafely("GITHUB_RUN_ATTEMPT is missing or malformed; skipping deploy report.", secrets);
      return;
    }
    const runAttempt = runAttemptParsed;

    const sha = process.env.GITHUB_SHA ?? "";
    if (!GIT_SHA_PATTERN.test(sha)) {
      warnSafely("GITHUB_SHA is missing or malformed; skipping deploy report.", secrets);
      return;
    }

    const ref = process.env.GITHUB_REF ?? "";
    if (!GIT_REF_PATTERN.test(ref)) {
      warnSafely("GITHUB_REF is missing or malformed; skipping deploy report.", secrets);
      return;
    }

    // \`DEPLOY_STARTED_AT\` is optional: when set, it must be a valid UTC ISO-8601 timestamp
    // (such as 2026-11-16T23:05:09Z). If invalid, omit \`startedAt\` and warn without skipping
    // the report.
    const startedAtRaw = process.env.DEPLOY_STARTED_AT ?? "";
    let startedAt;
    if (startedAtRaw.length > 0) {
      if (isValidUtcIsoTimestamp(startedAtRaw)) {
        startedAt = startedAtRaw;
      } else {
        warnSafely(
          "DEPLOY_STARTED_AT is malformed; omitting startedAt from deploy report.",
          secrets,
        );
      }
    }

    // \`report.mjs\` runs in an \`if: always()\` step after the SST step. If \`DEPLOY_RESULT\`
    // (\`steps.sst.outcome\`) is missing or holds an unrecognised string (for example the runner
    // aborted the step before recording an outcome), default to "failure" so an incomplete or
    // broken run is never recorded as having succeeded.
    const rawResult = process.env.DEPLOY_RESULT ?? "";
    const result = VALID_RESULTS.has(rawResult) ? rawResult : "failure";

    const requestUrl = process.env.ACTIONS_ID_TOKEN_REQUEST_URL ?? "";
    if (reportUrl && (!requestUrl || !requestToken)) {
      warnSafely(
        "ACTIONS_ID_TOKEN_REQUEST_URL or ACTIONS_ID_TOKEN_REQUEST_TOKEN is missing; the report is only saved as a file.",
        secrets,
      );
      reportUrl = undefined;
    }

    const maxDurationParsed = Number.parseInt(
      process.env.REPORT_MAX_DURATION_MS ?? String(DEFAULT_MAX_DURATION_MS),
      10,
    );
    const httpDurationMs =
      Number.isFinite(maxDurationParsed) && maxDurationParsed > 0
        ? maxDurationParsed
        : DEFAULT_MAX_DURATION_MS;

    const initialBackoffParsed = Number.parseInt(
      process.env.REPORT_INITIAL_BACKOFF_MS ?? String(DEFAULT_INITIAL_BACKOFF_MS),
      10,
    );
    const initialBackoffMs =
      Number.isFinite(initialBackoffParsed) && initialBackoffParsed > 0
        ? initialBackoffParsed
        : DEFAULT_INITIAL_BACKOFF_MS;

    const maxStateGzipParsed = Number.parseInt(
      process.env.REPORT_MAX_STATE_GZIP_BYTES ??
        process.env.REPORT_MAX_STATE_BYTES ??
        String(DEFAULT_MAX_STATE_GZIP_BYTES),
      10,
    );
    const stateGzipCap =
      Number.isFinite(maxStateGzipParsed) && maxStateGzipParsed > 0
        ? maxStateGzipParsed
        : DEFAULT_MAX_STATE_GZIP_BYTES;

    const stateTimeoutParsed = Number.parseInt(
      process.env.REPORT_STATE_TIMEOUT_MS ?? String(STATE_EXPORT_TIMEOUT_MS),
      10,
    );
    const stateTimeoutMs =
      Number.isFinite(stateTimeoutParsed) && stateTimeoutParsed > 0
        ? stateTimeoutParsed
        : STATE_EXPORT_TIMEOUT_MS;

    const outputsPath = process.env.SST_OUTPUTS_PATH || ".sst/outputs.json";
    const outputs = await readSstOutputs(outputsPath);

    const stateOutcome =
      action === "oidc-probe" || action === "diff"
        ? { stateExportSkipped: "not_applicable" }
        : await exportSstState(stage, stateGzipCap, stateTimeoutMs, secrets);

    const finishedAt = new Date().toISOString();

    const payload = {
      version: 1,
      repo: { owner, name },
      runId,
      runAttempt,
      sha,
      ref,
      stage,
      action,
      result,
      outputs,
      ...(stateOutcome.stateExportGzipBase64 !== undefined
        ? { stateExportGzipBase64: stateOutcome.stateExportGzipBase64 }
        : {}),
      ...(stateOutcome.stateExportBytes !== undefined
        ? { stateExportBytes: stateOutcome.stateExportBytes }
        : {}),
      ...(stateOutcome.stateExportSkipped !== undefined
        ? { stateExportSkipped: stateOutcome.stateExportSkipped }
        : {}),
      ...(startedAt ? { startedAt } : {}),
      finishedAt,
    };

    // Written first, so a failed or skipped push never loses the report.
    const outPath = process.env.REPORT_OUT_PATH || "ezzo-report.json";
    await writeFile(outPath, JSON.stringify(payload));

    if (!reportUrl) return;
    // Asked for last, so the short-lived token is fresh, and a failure here cannot lose the file above.
    const oidcToken = await requestOidcToken(requestUrl, requestToken, reportUrl.origin, {
      deadlineMs: Date.now() + httpDurationMs,
      initialBackoffMs,
      secrets,
    });
    secrets.push(oidcToken);
    await fetchWithRetry(
      reportUrl.toString(),
      {
        method: "POST",
        headers: {
          Authorization: \`Bearer \${oidcToken}\`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      },
      {
        deadlineMs: Date.now() + httpDurationMs,
        initialBackoffMs,
        secrets,
      },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    warnSafely(\`Could not send deploy report: \${message}\`, secrets);
  }
}

await main();
`;
}

/**
 * Returns the source of `.github/scripts/oidc-claims.mjs`.
 *
 * The generated script is plain Node 22 ESM with zero dependencies.
 * It requests a GitHub Actions OIDC token for audience `sts.amazonaws.com` and prints
 * ONLY the base64url-decoded JSON payload claims (never the raw JWT or signature).
 *
 * Decoding without cryptographic verification is intentional and safe here because:
 * 1. The script fetches the token directly from GitHub Actions' local runtime endpoint over TLS
 *    solely to let the coordinator inspect the real claim structure (`sub`, `repository_id`, etc.)
 *    in a throwaway repository.
 * 2. No trust or access decision is made by this script; actual verification happens in the
 *    user's AWS IAM OIDC provider and in `@ezzo-low/trust`.
 * 3. Omitting the signature ensures the log output cannot be replayed against AWS STS.
 */
export function oidcClaimsScriptSource(): string {
  return `#!/usr/bin/env node
// .github/scripts/oidc-claims.mjs
// Plain Node 22 ESM script (zero dependencies) that requests a GitHub Actions OIDC token
// for audience "sts.amazonaws.com" and prints ONLY the decoded payload claims (not the raw
// token and not the signature) so the coordinator can inspect real GitHub claim formats in
// a throwaway repo.
//
// Why decoding without signature verification is fine here:
// This script runs inside the GitHub Actions runner that just requested the token from the
// local runtime endpoint and only prints non-secret payload claims for human/test inspection.
// It makes no authorization decision. Printing the signature or full token would be unsafe
// because a signed token for "sts.amazonaws.com" could be replayed to AWS STS while valid.

const AWS_STS_AUDIENCE = "sts.amazonaws.com";

function redactSecrets(text, secrets) {
  let safe = String(text ?? "");
  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length > 0) {
      safe = safe.split(secret).join("[REDACTED]");
      for (const part of secret.split(".")) {
        if (part.length >= 8) {
          safe = safe.split(part).join("[REDACTED]");
        }
      }
    }
  }
  return safe;
}

async function main() {
  const secrets = [];
  const requestToken = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN ?? "";
  if (requestToken) secrets.push(requestToken);

  try {
    const requestUrl = process.env.ACTIONS_ID_TOKEN_REQUEST_URL ?? "";
    if (!requestUrl || !requestToken) {
      throw new Error(
        "ACTIONS_ID_TOKEN_REQUEST_URL and ACTIONS_ID_TOKEN_REQUEST_TOKEN must be set.",
      );
    }

    const url = new URL(requestUrl);
    url.searchParams.set("audience", AWS_STS_AUDIENCE);

    const response = await fetch(url.toString(), {
      method: "GET",
      headers: {
        Authorization: \`Bearer \${requestToken}\`,
        Accept: "application/json; api-version=2.0",
      },
    });

    if (!response.ok) {
      throw new Error(\`OIDC token request failed with HTTP \${response.status}.\`);
    }

    const data = await response.json();
    if (!data || typeof data.value !== "string" || data.value.length === 0) {
      throw new Error("OIDC token response did not include a token value.");
    }

    const jwt = data.value;
    secrets.push(jwt);

    const parts = jwt.split(".");
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
      throw new Error("OIDC token is not a three-part JWT.");
    }
    secrets.push(parts[0], parts[1], parts[2]);

    const payloadJson = Buffer.from(parts[1], "base64url").toString("utf8");
    const claims = JSON.parse(payloadJson);
    if (claims === null || typeof claims !== "object" || Array.isArray(claims)) {
      throw new Error("Decoded JWT payload is not a JSON object.");
    }

    process.stdout.write(\`\${JSON.stringify(claims, null, 2)}\\n\`);
  } catch (err) {
    const rawMessage = err instanceof Error ? err.message : String(err);
    process.stderr.write(\`\${redactSecrets(rawMessage, secrets)}\\n\`);
    process.exitCode = 1;
  }
}

await main();
`;
}

/**
 * Returns the source of `.github/scripts/expire-previews.mjs`.
 *
 * Runs on a schedule in the user's own repository and removes `preview-*` stages that have outlived
 * their time limit, so cleanup does not depend on ezzo-low being switched on. It reads the deploy
 * workflow's run history, where each run is named "<action> <stage>", and asks for a `remove` run
 * of every preview stage whose latest deploy is too old. It uses only the workflow's own token.
 *
 * - A stage whose latest run is still running is left alone.
 * - A stage whose latest run is a successful remove is done.
 * - A remove that failed is retried after a pause, and given up on after a few tries in a row.
 * - Nothing outside `preview-*` stages is ever touched: production, dev and pull-request
 *   stages are never matched.
 */
export function expirePreviewsScriptSource(): string {
  return `#!/usr/bin/env node
// .github/scripts/expire-previews.mjs
// Plain Node 22 ESM script (zero dependencies). Removes preview stages older than their time limit.

const TTL_MS = ${PREVIEW_TTL_MS};
const RETRY_MS = ${PREVIEW_REMOVE_RETRY_MS};
const MAX_TRIES = ${PREVIEW_MAX_REMOVE_TRIES};
const STAGE_PATTERN = ${STAGE_PATTERN.toString()};
const RUN_NAME = /^(deploy|remove) (${PREVIEW_PREFIX}[a-z0-9-]+)$/;

const api = (process.env.GITHUB_API_URL || "https://api.github.com").replace(/\\/+$/, "");
const repo = process.env.GITHUB_REPOSITORY ?? "";
const token = process.env.GH_TOKEN ?? "";
const workflow = process.env.DEPLOY_WORKFLOW || "deploy.yml";
const branch = process.env.DEFAULT_BRANCH || "main";
const now = Number.parseInt(process.env.EXPIRY_NOW_MS ?? "", 10) || Date.now();

if (!/^[A-Za-z0-9_.-]+\\/[A-Za-z0-9_.-]+$/.test(repo) || !token) {
  console.error("GITHUB_REPOSITORY or GH_TOKEN is missing; nothing to do.");
  process.exit(0);
}

async function call(path, init = {}) {
  const response = await fetch(\`\${api}\${path}\`, {
    ...init,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: \`Bearer \${token}\`,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
    },
  });
  if (!response.ok) throw new Error(\`GitHub answered \${response.status} for \${init.method ?? "GET"} \${path.split("?")[0]}\`);
  return response.status === 204 ? undefined : response.json();
}

// Newest first. Five pages of 100 is far more history than a preview's day.
const runs = [];
for (let page = 1; page <= 5; page++) {
  const data = await call(
    \`/repos/\${repo}/actions/workflows/\${workflow}/runs?event=workflow_dispatch&per_page=100&page=\${page}\`,
  );
  const batch = data?.workflow_runs ?? [];
  runs.push(...batch);
  if (batch.length < 100) break;
}

const byStage = new Map();
for (const run of runs) {
  const match = RUN_NAME.exec(run.name ?? "");
  if (!match || !STAGE_PATTERN.test(match[2])) continue;
  const list = byStage.get(match[2]) ?? [];
  // A re-run keeps created_at but restarts run_started_at, and the stage is only as old as its last attempt.
  list.push({ action: match[1], status: run.status, conclusion: run.conclusion, at: Date.parse(run.run_started_at ?? run.created_at) });
  byStage.set(match[2], list);
}

let failed = false;
for (const [stage, list] of byStage) {
  list.sort((a, b) => b.at - a.at);
  const latest = list[0];
  if (latest.status !== "completed") continue; // something is running on it now
  let due = false;
  if (latest.action === "deploy") {
    due = now - latest.at >= TTL_MS;
  } else if (latest.conclusion !== "success") {
    // A remove that failed. The clock is the deploy before the removes, not the failed attempts.
    let tries = 0;
    while (tries < list.length && list[tries].action === "remove" && list[tries].status === "completed" && list[tries].conclusion !== "success") tries++;
    const deploy = list[tries];
    if (tries >= MAX_TRIES) {
      console.log(\`\${stage}: \${tries} removes in a row failed; not trying again. Remove it by hand.\`);
      continue;
    }
    due = deploy?.action === "deploy" && now - deploy.at >= TTL_MS && now - latest.at >= RETRY_MS;
  }
  if (!due) continue;
  try {
    await call(\`/repos/\${repo}/actions/workflows/\${workflow}/dispatches\`, {
      method: "POST",
      body: JSON.stringify({ ref: branch, inputs: { action: "remove", stage } }),
    });
    console.log(\`\${stage}: asked for it to be removed.\`);
  } catch (error) {
    failed = true;
    console.error(\`\${stage}: \${error instanceof Error ? error.message : String(error)}\`);
  }
}
if (failed) process.exitCode = 1;
`;
}

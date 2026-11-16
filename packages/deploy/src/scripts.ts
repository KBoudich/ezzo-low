import { MAX_STATE_EXPORT_BYTES } from "./payload";

/**
 * Returns the source of `.github/scripts/report.mjs`.
 *
 * The generated script is plain Node 22 ESM with zero external dependencies.
 * It requests a GitHub Actions OIDC token whose audience is the origin of `PLATFORM_REPORT_URL`,
 * gathers `.sst/outputs.json` and `sst state export` (capped at `MAX_STATE_EXPORT_BYTES` UTF-8
 * bytes), and POSTs a `ReportPayload` JSON body to `PLATFORM_REPORT_URL`.
 *
 * Security & reliability invariants enforced by the script:
 * - Neither `ACTIONS_ID_TOKEN_REQUEST_TOKEN` nor the issued OIDC JWT (nor any segment of it)
 *   is ever printed, even if a server error response echoes the `Authorization` header back.
 * - Retries transient network errors and HTTP 408/429/5xx responses with exponential backoff
 *   within a bounded deadline, then prints a plain warning and exits `0` so reporting issues
 *   never turn a successful deploy red.
 */
export function reportScriptSource(): string {
  return `#!/usr/bin/env node
// .github/scripts/report.mjs
// Plain Node 22 ESM script (zero dependencies) that reports deploy status, SST outputs,
// and a size-capped \`sst state export\` snapshot back to the ezzo-low platform API,
// authenticating with a GitHub Actions OIDC token scoped to the report URL's origin.

import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { delimiter, resolve } from "node:path";

const DEFAULT_MAX_STATE_BYTES = ${MAX_STATE_EXPORT_BYTES};
const DEFAULT_MAX_DURATION_MS = 15_000;
const DEFAULT_INITIAL_BACKOFF_MS = 400;
const MAX_ATTEMPTS = 4;
const VALID_RESULTS = new Set(["success", "failure", "cancelled", "skipped"]);
const VALID_ACTIONS = new Set(["deploy", "remove", "diff", "oidc-probe"]);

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
 * Slices a UTF-8 Buffer to at most \`maxBytes\` bytes without splitting a multi-byte
 * UTF-8 codepoint at the boundary (RFC 3629 section 3).
 */
function truncateUtf8Buffer(buf, maxBytes) {
  if (buf.byteLength <= maxBytes) {
    return { text: buf.toString("utf8"), truncated: false };
  }
  let end = maxBytes;
  // Walk back over UTF-8 continuation bytes (0b10xxxxxx = 0x80..0xBF).
  while (end > 0 && (buf[end] & 0xc0) === 0x80) {
    end -= 1;
  }
  if (end > 0) {
    const lead = buf[end];
    let expectedLength = 1;
    if ((lead & 0xe0) === 0xc0) expectedLength = 2;
    else if ((lead & 0xf0) === 0xe0) expectedLength = 3;
    else if ((lead & 0xf8) === 0xf0) expectedLength = 4;
    if (end + expectedLength > maxBytes) {
      end -= 1;
    }
  }
  return { text: buf.subarray(0, end).toString("utf8"), truncated: true };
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
 * Runs \`sst state export --stage <stage>\` with \`node_modules/.bin\` on PATH
 * and caps the captured stdout at \`maxBytes\` UTF-8 bytes.
 * Stops accumulating stdout chunks once \`maxBytes + 4\` bytes have been seen
 * so a large Pulumi state never exhausts runner memory.
 */
function exportSstState(stage, maxBytes, timeoutMs) {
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
      resolveState({ stateExport: undefined, truncated: false });
      return;
    }

    const chunks = [];
    let collectedBytes = 0;
    let settled = false;

    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveState(value);
    };

    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Ignore kill errors when process already exited.
      }
      finish({ stateExport: undefined, truncated: false });
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (collectedBytes <= maxBytes) {
        chunks.push(buf);
      }
      collectedBytes += buf.byteLength;
    });

    child.on("error", () => {
      finish({ stateExport: undefined, truncated: false });
    });

    child.on("close", (code) => {
      if (code !== 0 && collectedBytes === 0) {
        finish({ stateExport: undefined, truncated: false });
        return;
      }
      const combined = Buffer.concat(chunks);
      if (combined.byteLength === 0) {
        finish({ stateExport: undefined, truncated: false });
        return;
      }
      const sliced = truncateUtf8Buffer(combined, maxBytes);
      finish({
        stateExport: sliced.text,
        truncated: sliced.truncated || collectedBytes > maxBytes,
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
    const reportUrlRaw = process.env.PLATFORM_REPORT_URL ?? "";
    if (!reportUrlRaw) {
      warnSafely("PLATFORM_REPORT_URL is not set; skipping deploy report.", secrets);
      return;
    }

    let reportUrl;
    try {
      reportUrl = new URL(reportUrlRaw);
    } catch {
      warnSafely("PLATFORM_REPORT_URL is not a valid URL.", secrets);
      return;
    }

    const requestUrl = process.env.ACTIONS_ID_TOKEN_REQUEST_URL ?? "";
    if (!requestUrl || !requestToken) {
      warnSafely(
        "ACTIONS_ID_TOKEN_REQUEST_URL or ACTIONS_ID_TOKEN_REQUEST_TOKEN is missing.",
        secrets,
      );
      return;
    }

    const maxDurationMs = Number.parseInt(
      process.env.REPORT_MAX_DURATION_MS ?? String(DEFAULT_MAX_DURATION_MS),
      10,
    );
    const initialBackoffMs = Number.parseInt(
      process.env.REPORT_INITIAL_BACKOFF_MS ?? String(DEFAULT_INITIAL_BACKOFF_MS),
      10,
    );
    const maxStateBytes = Number.parseInt(
      process.env.REPORT_MAX_STATE_BYTES ?? String(DEFAULT_MAX_STATE_BYTES),
      10,
    );

    const deadlineMs = Date.now() + (Number.isFinite(maxDurationMs) && maxDurationMs > 0 ? maxDurationMs : DEFAULT_MAX_DURATION_MS);
    const retryOptions = {
      deadlineMs,
      initialBackoffMs:
        Number.isFinite(initialBackoffMs) && initialBackoffMs > 0
          ? initialBackoffMs
          : DEFAULT_INITIAL_BACKOFF_MS,
      secrets,
    };

    const audience = reportUrl.origin;
    const oidcToken = await requestOidcToken(requestUrl, requestToken, audience, retryOptions);
    secrets.push(oidcToken);

    const repoFull = process.env.GITHUB_REPOSITORY ?? "";
    const slashIndex = repoFull.indexOf("/");
    const owner = slashIndex > 0 ? repoFull.slice(0, slashIndex) : "unknown";
    const name = slashIndex > 0 && slashIndex < repoFull.length - 1 ? repoFull.slice(slashIndex + 1) : "unknown";

    const runIdParsed = Number.parseInt(process.env.GITHUB_RUN_ID ?? "1", 10);
    const runAttemptParsed = Number.parseInt(process.env.GITHUB_RUN_ATTEMPT ?? "1", 10);
    const runId = Number.isSafeInteger(runIdParsed) && runIdParsed > 0 ? runIdParsed : 1;
    const runAttempt = Number.isSafeInteger(runAttemptParsed) && runAttemptParsed > 0 ? runAttemptParsed : 1;

    const sha = process.env.GITHUB_SHA || "unknown";
    const ref = process.env.GITHUB_REF || "refs/heads/main";
    const stage = process.env.DEPLOY_STAGE || "production";
    const rawAction = process.env.DEPLOY_ACTION || "deploy";
    const action = VALID_ACTIONS.has(rawAction) ? rawAction : "deploy";
    const rawResult = process.env.DEPLOY_RESULT || "failure";
    const result = VALID_RESULTS.has(rawResult) ? rawResult : "failure";

    const outputsPath = process.env.SST_OUTPUTS_PATH || ".sst/outputs.json";
    const outputs = await readSstOutputs(outputsPath);

    const stateCap =
      Number.isFinite(maxStateBytes) && maxStateBytes > 0 ? maxStateBytes : DEFAULT_MAX_STATE_BYTES;
    const stateTimeoutMs = Math.max(500, Math.min(5_000, deadlineMs - Date.now()));
    const { stateExport, truncated } =
      action === "oidc-probe"
        ? { stateExport: undefined, truncated: false }
        : await exportSstState(stage, stateCap, stateTimeoutMs);

    const startedAt = process.env.DEPLOY_STARTED_AT || undefined;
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
      ...(stateExport !== undefined ? { stateExport } : {}),
      truncated,
      ...(startedAt ? { startedAt } : {}),
      finishedAt,
    };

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
      retryOptions,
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

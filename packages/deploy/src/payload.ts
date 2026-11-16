import { z } from "zod";
import { StageName, WorkflowAction } from "./stage";

/**
 * Default maximum byte length for the gzip-compressed `sst state export` snapshot
 * (`256 KiB = 262,144 bytes`).
 *
 * Why 256 KiB compressed:
 * - Base64 encoding expands 256 KiB to ~349 KiB of ASCII in the JSON body, keeping the
 *   entire report POST payload well under typical serverless request limits (1 MiB–6 MiB on
 *   AWS API Gateway / Lambda and Cloudflare Workers).
 * - Pulumi/SST state JSON is highly repetitive and typically compresses 8x–15x with gzip,
 *   so 256 KiB of gzip holds roughly 2 MiB–4 MiB of uncompressed state without ever truncating
 *   or corrupting the JSON document.
 * - If even the compressed state exceeds this cap, no state is sent and `stateExportSkipped`
 *   is set to `"too_large"`.
 */
export const MAX_STATE_EXPORT_GZIP_BYTES = 262_144;

/**
 * Alias for {@link MAX_STATE_EXPORT_GZIP_BYTES} retained for callers referencing the cap constant.
 */
export const MAX_STATE_EXPORT_BYTES = MAX_STATE_EXPORT_GZIP_BYTES;

/**
 * Default timeout in milliseconds given to `sst state export` (`60,000 ms = 60 seconds`),
 * independent of the HTTP timeout budget used for OIDC token acquisition and report delivery.
 */
export const STATE_EXPORT_TIMEOUT_MS = 60_000;

/** Possible outcomes of the SST step in the deploy workflow. */
export const REPORT_RESULTS = ["success", "failure", "cancelled", "skipped"] as const;

const REPORT_RESULT_SET: ReadonlySet<string> = new Set(REPORT_RESULTS);

/**
 * Zod schema for the outcome of the deploy step (`steps.<id>.outcome` in GitHub Actions).
 * Uses `.refine` rather than `z.enum` so a rejected string is never echoed in `ZodError.issues`.
 */
export const ReportResult = z
  .string({
    errorMap: () => ({
      message: "Invalid deploy result: expected success, failure, cancelled, or skipped.",
    }),
  })
  .refine((value): value is (typeof REPORT_RESULTS)[number] => REPORT_RESULT_SET.has(value), {
    message: "Invalid deploy result: expected success, failure, cancelled, or skipped.",
  });
export type ReportResult = z.infer<typeof ReportResult>;

/** Reasons why `stateExportGzipBase64` was omitted from a {@link ReportPayload}. */
export const STATE_EXPORT_SKIP_REASONS = [
  "too_large",
  "timeout",
  "failed",
  "not_applicable",
] as const;

const STATE_EXPORT_SKIP_SET: ReadonlySet<string> = new Set(STATE_EXPORT_SKIP_REASONS);

/**
 * Zod schema for the reason why `sst state export` was not included in the report payload.
 * Uses `.refine` rather than `z.enum` so a rejected string is never echoed in `ZodError.issues`.
 */
export const StateExportSkipReason = z
  .string({
    errorMap: () => ({
      message:
        "Invalid stateExportSkipped reason: expected too_large, timeout, failed, or not_applicable.",
    }),
  })
  .refine(
    (value): value is (typeof STATE_EXPORT_SKIP_REASONS)[number] =>
      STATE_EXPORT_SKIP_SET.has(value),
    {
      message:
        "Invalid stateExportSkipped reason: expected too_large, timeout, failed, or not_applicable.",
    },
  );
export type StateExportSkipReason = z.infer<typeof StateExportSkipReason>;

/**
 * Pattern for a Git commit SHA in GitHub Actions (`GITHUB_SHA`):
 * exactly 40 lowercase hex characters (SHA-1 repositories) or 64 lowercase hex characters
 * (SHA-256 repositories).
 */
export const GIT_SHA_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * Pattern for a single GitHub repository identifier segment (`owner` or `name` in
 * `GITHUB_REPOSITORY`), matching `[A-Za-z0-9_.-]+` and explicitly excluding `.` and `..`.
 */
export const REPO_PART_PATTERN = /^(?!\.\.?$)[A-Za-z0-9_.-]+$/;

/**
 * Pattern for a full `owner/name` repository string (`GITHUB_REPOSITORY`), where both
 * segments match `[A-Za-z0-9_.-]+` and neither segment is `.` or `..`.
 */
export const GITHUB_REPOSITORY_PATTERN = /^(?!\.\.?\/)[A-Za-z0-9_.-]+\/(?!\.\.?$)[A-Za-z0-9_.-]+$/;

/**
 * Pattern for a full Git ref in GitHub Actions (`GITHUB_REF`):
 * starts with `refs/` followed by one or more non-whitespace, non-control characters
 * (`0x00`–`0x1F` and `0x7F` are rejected alongside whitespace).
 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: intentionally rejects ASCII control characters in refs
export const GIT_REF_PATTERN = /^refs\/[^\s\x00-\x1f\x7f]+$/;

/**
 * Pattern for positive integers written in canonical base-10 decimal (`GITHUB_RUN_ID`,
 * `GITHUB_RUN_ATTEMPT`), rejecting leading zeros (`"012"`), scientific notation (`"1e3"`),
 * signs, and whitespace.
 */
export const POSITIVE_DECIMAL_INT_PATTERN = /^[1-9][0-9]*$/;

/**
 * Pattern for a UTC ISO-8601 timestamp (`DEPLOY_STARTED_AT` and `finishedAt`) formatted as
 * `YYYY-MM-DDTHH:mm:ssZ` (with optional fractional seconds) and validated for calendar/clock ranges;
 * paired with `Date.parse` to reject non-existent calendar dates such as `2026-02-30`.
 */
export const UTC_ISO_TIMESTAMP_PATTERN =
  /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?Z$/;

/**
 * Returns `true` when `value` is a valid UTC ISO-8601 timestamp (e.g. `2026-11-16T23:05:09Z`)
 * whose calendar date actually exists (rejecting rollovers like `2026-02-30T00:00:00Z`).
 */
export function isValidUtcIsoTimestamp(value: string): boolean {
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
 * Positive integer schema that accepts either a positive integer number or a base-10 numeric
 * string (since GitHub Actions exposes `GITHUB_RUN_ID` and `GITHUB_RUN_ATTEMPT` as strings)
 * and normalizes to `number`.
 */
const PositiveInt = z
  .union(
    [
      z.number().int().positive(),
      z
        .string()
        .regex(POSITIVE_DECIMAL_INT_PATTERN, "Expected a positive integer string.")
        .transform((val) => Number.parseInt(val, 10)),
    ],
    {
      errorMap: () => ({ message: "Expected a positive integer." }),
    },
  )
  .refine((val) => Number.isSafeInteger(val) && val > 0, {
    message: "Expected a positive safe integer.",
  });

const NonNegativeInt = z
  .number({
    errorMap: () => ({ message: "Expected a non-negative integer." }),
  })
  .int("Expected an integer byte count.")
  .nonnegative("Expected a non-negative byte count.")
  .refine((val) => Number.isSafeInteger(val), {
    message: "Expected a safe integer byte count.",
  });

const NonEmptyString = z
  .string({
    errorMap: () => ({ message: "Expected a non-empty string." }),
  })
  .min(1, "Expected a non-empty string.");

const RepoPartString = z
  .string({
    errorMap: () => ({
      message:
        "Invalid repository identifier segment: expected [A-Za-z0-9_.-]+ and neither '.' nor '..'.",
    }),
  })
  .refine((val) => REPO_PART_PATTERN.test(val), {
    message:
      "Invalid repository identifier segment: expected [A-Za-z0-9_.-]+ and neither '.' nor '..'.",
  });

const GitShaString = z
  .string({
    errorMap: () => ({
      message: "Invalid Git SHA: expected 40 or 64 lowercase hexadecimal characters.",
    }),
  })
  .refine((val) => GIT_SHA_PATTERN.test(val), {
    message: "Invalid Git SHA: expected 40 or 64 lowercase hexadecimal characters.",
  });

const GitRefString = z
  .string({
    errorMap: () => ({
      message:
        "Invalid Git ref: must start with 'refs/' and contain no whitespace or control characters.",
    }),
  })
  .refine((val) => GIT_REF_PATTERN.test(val), {
    message:
      "Invalid Git ref: must start with 'refs/' and contain no whitespace or control characters.",
  });

const UtcIsoTimestampString = z
  .string({
    errorMap: () => ({
      message: "Invalid UTC ISO-8601 timestamp: expected format YYYY-MM-DDTHH:mm:ssZ.",
    }),
  })
  .refine((val) => isValidUtcIsoTimestamp(val), {
    message: "Invalid UTC ISO-8601 timestamp: expected format YYYY-MM-DDTHH:mm:ssZ.",
  });

/**
 * Schema for the report-back payload POSTed by `.github/scripts/report.mjs` to the platform API
 * at the end of every deploy job.
 *
 * Security notice — self-reported body vs. verified OIDC token claims:
 * Every field in this JSON payload (`repo`, `runId`, `runAttempt`, `sha`, `ref`, `stage`,
 * `action`, `result`, `outputs`, `stateExportGzipBase64`, `stateExportBytes`,
 * `stateExportSkipped`, `startedAt`, and `finishedAt`) is populated from environment variables
 * and files inside the workflow runner and is therefore self-reported by code running in the
 * user's repository. The platform MUST NOT trust `repo`, `runId`, `sha`, `ref`, or `stage` from
 * the request body alone; it must verify the `Authorization: Bearer <oidc-token>` JWT and trust
 * only the claims inside the verified OIDC token, comparing the body fields against the token's
 * `repository`, `repository_id`, `run_id`, `sha`, and `ref` claims and rejecting the report on
 * any mismatch.
 */
export const ReportPayload = z.object({
  version: z.literal(1, {
    errorMap: () => ({ message: "Unsupported report payload version; expected 1." }),
  }),
  repo: z.object({
    owner: RepoPartString,
    name: RepoPartString,
  }),
  runId: PositiveInt,
  runAttempt: PositiveInt,
  sha: GitShaString,
  ref: GitRefString,
  stage: StageName,
  action: WorkflowAction,
  result: ReportResult,
  outputs: z.record(
    z.string({ errorMap: () => ({ message: "Expected string key." }) }),
    z.string({ errorMap: () => ({ message: "Expected string output value." }) }),
  ),
  stateExportGzipBase64: NonEmptyString.optional(),
  stateExportBytes: NonNegativeInt.optional(),
  stateExportSkipped: StateExportSkipReason.optional(),
  startedAt: UtcIsoTimestampString.optional(),
  finishedAt: UtcIsoTimestampString.optional(),
});

/** Validated report-back payload shared between the workflow script and the platform API. */
export type ReportPayload = z.infer<typeof ReportPayload>;

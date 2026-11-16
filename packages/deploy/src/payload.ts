import { z } from "zod";
import { StageName, WorkflowAction } from "./stage";

/**
 * Default maximum UTF-8 byte length for `sst state export` included in the report payload
 * (256 KiB = 262,144 bytes). Larger states are truncated to this limit with `truncated: true`
 * so the report POST body stays well under typical serverless API gateway / Lambda payload caps.
 */
export const MAX_STATE_EXPORT_BYTES = 262_144;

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
        .regex(/^[1-9][0-9]*$/, "Expected a positive integer string.")
        .transform((val) => Number.parseInt(val, 10)),
    ],
    {
      errorMap: () => ({ message: "Expected a positive integer." }),
    },
  )
  .refine((val) => Number.isSafeInteger(val) && val > 0, {
    message: "Expected a positive safe integer.",
  });

const NonEmptyString = z
  .string({
    errorMap: () => ({ message: "Expected a non-empty string." }),
  })
  .min(1, "Expected a non-empty string.");

/**
 * Schema for the report-back payload POSTed by `.github/scripts/report.mjs` to the platform API
 * at the end of every deploy job.
 */
export const ReportPayload = z.object({
  version: z.literal(1, {
    errorMap: () => ({ message: "Unsupported report payload version; expected 1." }),
  }),
  repo: z.object({
    owner: NonEmptyString,
    name: NonEmptyString,
  }),
  runId: PositiveInt,
  runAttempt: PositiveInt,
  sha: NonEmptyString,
  ref: NonEmptyString,
  stage: StageName,
  action: WorkflowAction,
  result: ReportResult,
  outputs: z.record(
    z.string({ errorMap: () => ({ message: "Expected string key." }) }),
    z.string({ errorMap: () => ({ message: "Expected string output value." }) }),
  ),
  stateExport: z
    .string({ errorMap: () => ({ message: "Expected string stateExport." }) })
    .optional(),
  truncated: z.boolean({ errorMap: () => ({ message: "Expected boolean truncated flag." }) }),
  startedAt: NonEmptyString.optional(),
  finishedAt: NonEmptyString.optional(),
});

/** Validated report-back payload shared between the workflow script and the platform API. */
export type ReportPayload = z.infer<typeof ReportPayload>;

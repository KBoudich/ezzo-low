import { z } from "zod";

/** Maximum length permitted for any stage name (`production`, `pr-<n>`, or custom test stage). */
export const STAGE_MAX_LENGTH = 20;

/**
 * Valid stage names are 1 to 20 characters of lowercase ASCII letters, digits, and hyphens,
 * and never start or end with a hyphen.
 */
export const STAGE_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,18}[a-z0-9])?$/;

/** Actions that the deploy workflow can execute. */
export const WORKFLOW_ACTIONS = ["deploy", "remove", "diff", "oidc-probe"] as const;

const WORKFLOW_ACTION_SET: ReadonlySet<string> = new Set(WORKFLOW_ACTIONS);

/**
 * Zod schema for the workflow action name.
 * Uses `.refine` rather than `z.enum` so a rejected string is never echoed in `ZodError.issues`.
 */
export const WorkflowAction = z
  .string({
    errorMap: () => ({
      message: "Invalid workflow action: expected deploy, remove, diff, or oidc-probe.",
    }),
  })
  .refine((value): value is (typeof WORKFLOW_ACTIONS)[number] => WORKFLOW_ACTION_SET.has(value), {
    message: "Invalid workflow action: expected deploy, remove, diff, or oidc-probe.",
  });
export type WorkflowAction = z.infer<typeof WorkflowAction>;

/**
 * Validates a candidate stage name and returns it unchanged when valid.
 *
 * Throws an `Error` describing the violated constraint without echoing the rejected string,
 * so an accidentally supplied secret or token never appears in error messages.
 */
export function validateStage(stage: string): string {
  if (typeof stage !== "string" || stage.length === 0) {
    throw new Error("Invalid stage name: must not be empty.");
  }
  if (stage.length > STAGE_MAX_LENGTH) {
    throw new Error(
      `Invalid stage name: length ${stage.length} exceeds maximum of ${STAGE_MAX_LENGTH} characters.`,
    );
  }
  if (stage.startsWith("-") || stage.endsWith("-")) {
    throw new Error("Invalid stage name: must not start or end with a hyphen.");
  }
  if (!/^[a-z0-9-]+$/.test(stage)) {
    throw new Error(
      "Invalid stage name: must contain only lowercase letters, digits, and hyphens ([a-z0-9-]).",
    );
  }
  return stage;
}

/** Zod schema for a validated stage name. */
export const StageName = z
  .string({
    errorMap: () => ({ message: "Invalid stage name: expected a string." }),
  })
  .superRefine((value, ctx) => {
    try {
      validateStage(value);
    } catch (err) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: err instanceof Error ? err.message : "Invalid stage name.",
      });
    }
  });
export type StageName = z.infer<typeof StageName>;

/** Inputs used to determine the SST stage for a GitHub Actions workflow run. */
export interface StageInput {
  /** GitHub event name (`push`, `pull_request`, or `workflow_dispatch`). */
  event: string;
  /** Git ref (for example `refs/heads/main`), checked on `push` events when provided. */
  ref?: string;
  /** Optional default branch name; when provided on `push`, rejects pushes to other branches. */
  defaultBranch?: string;
  /** Pull request number (positive integer or numeric string), required for `pull_request`. */
  prNumber?: number | string;
  /** User-supplied stage input, required for `workflow_dispatch`. */
  dispatchStage?: string;
}

/**
 * Computes and validates the SST stage name for a workflow run.
 *
 * - `push` -> `"production"` (rejects tag refs or non-default branch refs when `defaultBranch` is set)
 * - `pull_request` -> `"pr-<prNumber>"`
 * - `workflow_dispatch` -> validated `dispatchStage` (never silently rewritten)
 *
 * Throws an `Error` if the event is unsupported or the resulting stage name is invalid.
 */
export function stageFor(input: StageInput): string {
  const { event, ref, defaultBranch, prNumber, dispatchStage } = input;

  switch (event) {
    case "push": {
      if (ref !== undefined) {
        if (ref.length === 0) {
          throw new Error("Push event ref must not be empty.");
        }
        if (ref.startsWith("refs/") && !ref.startsWith("refs/heads/")) {
          throw new Error("Push deploy requires a branch ref under refs/heads/.");
        }
        if (defaultBranch !== undefined && defaultBranch.length > 0) {
          const branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
          if (branch !== defaultBranch) {
            throw new Error("Push deploy only runs for the configured default branch.");
          }
        }
      }
      return validateStage("production");
    }

    case "pull_request": {
      if (
        prNumber === undefined ||
        prNumber === null ||
        (typeof prNumber === "number" && (!Number.isInteger(prNumber) || prNumber <= 0))
      ) {
        throw new Error("Pull request deploy requires a positive integer prNumber.");
      }
      const raw = String(prNumber);
      if (!/^[1-9][0-9]*$/.test(raw)) {
        throw new Error("Pull request deploy requires a positive integer prNumber.");
      }
      return validateStage(`pr-${raw}`);
    }

    case "workflow_dispatch": {
      if (typeof dispatchStage !== "string" || dispatchStage.length === 0) {
        throw new Error("Workflow dispatch requires a non-empty stage input.");
      }
      return validateStage(dispatchStage);
    }

    default:
      throw new Error(
        "Unsupported workflow event; expected push, pull_request, or workflow_dispatch.",
      );
  }
}

/** Inputs used to determine the workflow action (`deploy`, `remove`, `diff`, `oidc-probe`). */
export interface ActionInput {
  /** GitHub event name (`push`, `pull_request`, or `workflow_dispatch`). */
  event: string;
  /** `github.event.action` for `pull_request` events (`opened`, `synchronize`, `reopened`, `closed`). */
  prAction?: string;
  /** `inputs.action` for `workflow_dispatch` events. */
  dispatchAction?: string;
}

/**
 * Computes and validates the workflow action for a run.
 *
 * - `push` -> `"deploy"`
 * - `pull_request` (`opened`, `synchronize`, `reopened`, or omitted) -> `"deploy"`
 * - `pull_request` (`closed`) -> `"remove"`
 * - `workflow_dispatch` -> validated `dispatchAction`
 *
 * Throws an `Error` if the event or action is invalid.
 */
export function actionFor(input: ActionInput): WorkflowAction {
  const { event, prAction, dispatchAction } = input;

  switch (event) {
    case "push":
      return "deploy";

    case "pull_request": {
      if (prAction === "closed") {
        return "remove";
      }
      if (
        prAction === undefined ||
        prAction === "opened" ||
        prAction === "synchronize" ||
        prAction === "reopened"
      ) {
        return "deploy";
      }
      throw new Error(
        "Unsupported pull_request action; expected opened, synchronize, reopened, or closed.",
      );
    }

    case "workflow_dispatch": {
      const parsed = WorkflowAction.safeParse(dispatchAction);
      if (!parsed.success) {
        throw new Error("Invalid workflow action: expected deploy, remove, diff, or oidc-probe.");
      }
      return parsed.data;
    }

    default:
      throw new Error(
        "Unsupported workflow event; expected push, pull_request, or workflow_dispatch.",
      );
  }
}

/**
 * Generates the POSIX shell script that sets `STAGE` from environment variables
 * (`EVENT_NAME`, `GIT_REF`, `DEFAULT_BRANCH`, `PR_NUMBER`, `DISPATCH_STAGE`)
 * using the exact same rules and constants as {@link stageFor}.
 *
 * Uses `printf` rather than `echo` and `case` pattern matching rather than `[` regexes
 * so untrusted values starting with `-n`/`-e` or containing spaces/metacharacters cannot
 * alter command flags or inject shell syntax.
 */
function shVar(expr: string): string {
  return `$${`{${expr}}`}`;
}

export function stageShellScript(): string {
  return [
    `case "${shVar("EVENT_NAME:-")}" in`,
    "  push)",
    `    if [ "${shVar("GIT_REF+set")}" = "set" ] && [ -z "$GIT_REF" ]; then`,
    "      printf 'Push event ref must not be empty.\\n' >&2",
    "      exit 1",
    "    fi",
    `    case "${shVar("GIT_REF:-")}" in`,
    '      ""|refs/heads/*) ;;',
    "      refs/*)",
    "        printf 'Push deploy requires a branch ref under refs/heads/.\\n' >&2",
    "        exit 1",
    "        ;;",
    "    esac",
    `    if [ -n "${shVar("DEFAULT_BRANCH:-")}" ] && [ -n "${shVar("GIT_REF:-")}" ]; then`,
    `      BRANCH_NAME="${shVar("GIT_REF#refs/heads/")}"`,
    '      if [ "$BRANCH_NAME" != "$DEFAULT_BRANCH" ]; then',
    "        printf 'Push deploy only runs for the configured default branch.\\n' >&2",
    "        exit 1",
    "      fi",
    "    fi",
    '    STAGE="production"',
    "    ;;",
    "  pull_request)",
    `    case "${shVar("PR_NUMBER:-")}" in`,
    '      ""|*[!0-9]*|0*)',
    "        printf 'Pull request deploy requires a positive integer prNumber.\\n' >&2",
    "        exit 1",
    "        ;;",
    "    esac",
    '    STAGE="pr-$PR_NUMBER"',
    "    ;;",
    "  workflow_dispatch)",
    `    if [ -z "${shVar("DISPATCH_STAGE:-")}" ]; then`,
    "      printf 'Workflow dispatch requires a non-empty stage input.\\n' >&2",
    "      exit 1",
    "    fi",
    '    STAGE="$DISPATCH_STAGE"',
    "    ;;",
    "  *)",
    "    printf 'Unsupported workflow event; expected push, pull_request, or workflow_dispatch.\\n' >&2",
    "    exit 1",
    "    ;;",
    "esac",
    "",
    'if [ -z "$STAGE" ]; then',
    "  printf 'Invalid stage name: must not be empty.\\n' >&2",
    "  exit 1",
    "fi",
    `if [ "${shVar("#STAGE")}" -gt ${STAGE_MAX_LENGTH} ]; then`,
    `  printf 'Invalid stage name: length %s exceeds maximum of ${STAGE_MAX_LENGTH} characters.\\n' "${shVar("#STAGE")}" >&2`,
    "  exit 1",
    "fi",
    'case "$STAGE" in',
    "  -*|*-)",
    "    printf 'Invalid stage name: must not start or end with a hyphen.\\n' >&2",
    "    exit 1",
    "    ;;",
    "  *[!a-z0-9-]*)",
    "    printf 'Invalid stage name: must contain only lowercase letters, digits, and hyphens ([a-z0-9-]).\\n' >&2",
    "    exit 1",
    "    ;;",
    "esac",
  ].join("\n");
}

/**
 * Generates the POSIX shell script that sets `ACTION` from environment variables
 * (`EVENT_NAME`, `PR_ACTION`, `DISPATCH_ACTION`) using the same rules as {@link actionFor}.
 */
export function actionShellScript(): string {
  const validDispatchPattern = WORKFLOW_ACTIONS.join("|");
  return [
    `case "${shVar("EVENT_NAME:-")}" in`,
    "  push)",
    '    ACTION="deploy"',
    "    ;;",
    "  pull_request)",
    `    case "${shVar("PR_ACTION:-")}" in`,
    "      closed)",
    '        ACTION="remove"',
    "        ;;",
    '      ""|opened|synchronize|reopened)',
    '        ACTION="deploy"',
    "        ;;",
    "      *)",
    "        printf 'Unsupported pull_request action; expected opened, synchronize, reopened, or closed.\\n' >&2",
    "        exit 1",
    "        ;;",
    "    esac",
    "    ;;",
    "  workflow_dispatch)",
    `    case "${shVar("DISPATCH_ACTION:-")}" in`,
    `      ${validDispatchPattern})`,
    '        ACTION="$DISPATCH_ACTION"',
    "        ;;",
    "      *)",
    "        printf 'Invalid workflow action: expected deploy, remove, diff, or oidc-probe.\\n' >&2",
    "        exit 1",
    "        ;;",
    "    esac",
    "    ;;",
    "  *)",
    "    printf 'Unsupported workflow event; expected push, pull_request, or workflow_dispatch.\\n' >&2",
    "    exit 1",
    "    ;;",
    "esac",
  ].join("\n");
}

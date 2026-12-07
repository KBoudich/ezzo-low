import type { Files } from "@ezzo-low/graph";
import { z } from "zod";
import { expirePreviewsScriptSource, oidcClaimsScriptSource, reportScriptSource } from "./scripts";
import { actionShellScript, stageShellScript, WORKFLOW_ACTIONS } from "./stage";

/** Repository variable holding the IAM role ARN assumed by GitHub Actions via OIDC. */
export const AWS_ROLE_ARN = "AWS_ROLE_ARN";

/** Default repository variable holding the platform endpoint URL that receives deploy reports. */
export const PLATFORM_REPORT_URL = "PLATFORM_REPORT_URL";

/**
 * The secrets a Cloudflare deploy needs. Kept for a caller that names only the provider: any provider's secrets can be
 * passed as `credentials`, and these are what that defaults to for Cloudflare.
 */
export const CLOUDFLARE_SECRETS = [
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_DEFAULT_ACCOUNT_ID",
] as const;
/**
 * The GitHub environments a deploy with secrets runs in: the one named production can require an approval, so a
 * production deploy waits for a person, and the secrets are only available inside them.
 */
export const CLOUDFLARE_ENVIRONMENTS = { production: "production", other: "preview" } as const;

/** Path of the generated GitHub Actions workflow inside the user's repository. */
export const WORKFLOW_FILE = ".github/workflows/deploy.yml";

/** Path of the generated workflow that removes previews past their time limit. */
export const EXPIRY_WORKFLOW_FILE = ".github/workflows/preview-expiry.yml";
/** Path of the script that workflow runs. */
export const EXPIRY_SCRIPT_FILE = ".github/scripts/expire-previews.mjs";

/** Path of the generated report-back script inside the user's repository. */
export const REPORT_SCRIPT_FILE = ".github/scripts/report.mjs";

/** Path of the generated OIDC claim inspection script inside the user's repository. */
/** Refuses a deploy of a stack that exposes something unauthenticated, in CI as well as in the designer. */
export const SECURITY_SCRIPT_FILE = ".github/scripts/ezzo-security-check.mjs";
export const OIDC_CLAIMS_SCRIPT_FILE = ".github/scripts/oidc-claims.mjs";

/**
 * Third-party GitHub Actions pinned by version tag in `.github/workflows/deploy.yml`.
 * Exported so tests and callers can inspect the exact tags emitted.
 */
export const PINNED_ACTIONS = {
  checkout: "actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
  setupNode: "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020",
  setupBun: "oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6",
  configureAwsCredentials:
    "aws-actions/configure-aws-credentials@7474bc4690e29a8392af63c5b98e7449536d5c3a",
  uploadArtifact: "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02",
} as const;

/**
 * The tag each commit above was the tip of when it was pinned, written beside it so a person reading the workflow
 * can tell what it is. Tags can be moved to other code; a commit cannot, so the commit is what runs.
 */
const PINNED_TAGS: Record<keyof typeof PINNED_ACTIONS, string> = {
  checkout: "v4",
  setupNode: "v4",
  setupBun: "v2",
  configureAwsCredentials: "v4",
  uploadArtifact: "v4",
};
const pin = (action: keyof typeof PINNED_ACTIONS) =>
  `${PINNED_ACTIONS[action]} # ${PINNED_TAGS[action]}`;

/** Where report.mjs writes the report, and what the workflow uploads. */
export const REPORT_FILE = "ezzo-report.json";
/** The artifact name is per attempt: a re-run cannot upload a second artifact under the same name. */
export const REPORT_ARTIFACT_PREFIX = "ezzo-report-";

const SAFE_APP_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SAFE_BRANCH_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;
const SAFE_NODE_VERSION = /^[0-9A-Za-z][0-9A-Za-z._*-]{0,31}$/;
const SAFE_AWS_REGION = /^[a-z]{2}(-[a-z]+)+-\d+$/;
const SAFE_ENV_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/**
 * Zod schema for {@link deployFiles} configuration options.
 * Error messages describe the violated constraint without echoing rejected values.
 */
export const DeployOptions = z.object({
  /**
   * The security check, as a script the workflow runs before it installs anything for a deploy. Absent, the workflow has
   * no such step (a project that was never checked by the designer).
   */
  securityScript: z.string().optional(),
  /**
   * Deploy without being asked: a push to the default branch deploys `production`, and every pull request deploys
   * a `pr-<number>` stage. Off by default, so the workflow only runs when someone starts it ("Deploy preview" in
   * ezzo-low, or "Run workflow" on GitHub). Pushing the stack's files to the repository then deploys nothing.
   */
  automatic: z.boolean().default(false),
  appName: z
    .string({ errorMap: () => ({ message: "Invalid appName: expected a string." }) })
    .refine((v) => SAFE_APP_NAME.test(v), {
      message:
        "Invalid appName: must be 1-64 characters of letters, digits, dots, underscores, or hyphens.",
    }),
  defaultBranch: z
    .string({ errorMap: () => ({ message: "Invalid defaultBranch: expected a string." }) })
    .refine((v) => SAFE_BRANCH_NAME.test(v) && !v.includes(".."), {
      message: "Invalid defaultBranch: must be a safe git branch name without '..' or whitespace.",
    }),
  nodeVersion: z
    .string({ errorMap: () => ({ message: "Invalid nodeVersion: expected a string." }) })
    .refine((v) => SAFE_NODE_VERSION.test(v), {
      message: "Invalid nodeVersion: must be a valid Node.js version string.",
    })
    .default("22"),
  packageManager: z.enum(["bun", "npm"], {
    errorMap: () => ({ message: "Invalid packageManager: expected 'bun' or 'npm'." }),
  }),
  /**
   * The providers the stack deploys with, by name. AWS signs in with a short-lived OIDC role. Any other provider that
   * needs credentials has no such sign-in, so its secrets are kept in the repository: see `credentials`.
   */
  providers: z
    .array(
      z
        .string()
        .regex(/^[a-z][a-z0-9-]*$/, { message: "Invalid providers: names such as aws or vercel." }),
      { errorMap: () => ({ message: "Invalid providers: expected a list of provider names." }) },
    )
    .min(1, { message: "Invalid providers: at least one is needed." })
    .default(["aws"]),
  /**
   * The secrets the providers need, by the name of the environment variable they read (`VERCEL_API_TOKEN`). They are
   * kept in the repository's `production` and `preview` environments and handed only to the step that runs SST.
   * Left out, a stack on Cloudflare gets Cloudflare's two.
   */
  credentials: z
    .array(
      z.string().regex(/^[A-Z][A-Z0-9_]*$/, {
        message: "Invalid credentials: names such as VERCEL_API_TOKEN.",
      }),
    )
    .max(20)
    .default([]),
  /**
   * Whether the deploy job runs in the GitHub environments `production` and `preview`, which scope the provider secrets
   * and let `production` wait for an approval. A job in an environment presents an environment subject to AWS, and the
   * deploy role the designer makes trusts only the default branch, so with AWS this is off by default: the secrets are
   * then ordinary repository secrets and a production deploy is not held for approval. Default: on without AWS.
   */
  environments: z.boolean().optional(),
  /**
   * Add a `diff` job before the deploy: `sst diff` for the stage, shown in the run's summary, so what a deploy would
   * change can be read before it starts (and, with environments, before a production approval). It never deploys.
   */
  diffGate: z.boolean().default(false),
  /** Needed when the stack deploys to AWS. */
  awsRegion: z
    .string({ errorMap: () => ({ message: "Invalid awsRegion: expected a string." }) })
    .refine((v) => SAFE_AWS_REGION.test(v), {
      message: "Invalid awsRegion: must be a valid AWS region identifier (e.g. eu-west-1).",
    })
    .optional(),
  reportUrlVariable: z
    .string({ errorMap: () => ({ message: "Invalid reportUrlVariable: expected a string." }) })
    .refine((v) => SAFE_ENV_IDENTIFIER.test(v), {
      message:
        "Invalid reportUrlVariable: must be a valid GitHub Actions variable identifier ([A-Za-z_][A-Za-z0-9_]*).",
    })
    .default(PLATFORM_REPORT_URL),
});

/** Input options accepted by {@link deployFiles} and {@link deployWorkflowYaml}. */
export type DeployOptions = z.input<typeof DeployOptions>;

function indentBlock(text: string, spaces: number): string {
  const prefix = " ".repeat(spaces);
  return text
    .split("\n")
    .map((line) => (line.length > 0 ? `${prefix}${line}` : ""))
    .join("\n");
}

/** Formats a GitHub Actions `${{ ... }}` expression outside of `run:` blocks. */
function ghExpr(expr: string): string {
  return `$${`{{ ${expr} }}`}`;
}

/**
 * Installs the project's dependencies: the root, then every package that has its own package.json.
 * A site such as `packages/web` (Astro, Vite) keeps its own dependencies, and `sst deploy` builds it
 * with `astro build` or `vite build`, which fail with "command not found" if only the root was installed.
 * Doing it here, not in the user's package.json, means an existing repository gets it with a new workflow.
 */
export function installDependenciesScript(installCmd: string): string {
  return [
    "set -eu",
    installCmd,
    "for dir in packages/*/; do",
    '  if [ -f "$dir/package.json" ]; then',
    `    (cd "$dir" && ${installCmd})`,
    "  fi",
    "done",
  ].join("\n");
}

function buildContextStepRun(): string {
  return [
    "set -eu",
    stageShellScript(),
    "",
    actionShellScript(),
    "",
    'printf \'stage=%s\\n\' "$STAGE" >> "$GITHUB_OUTPUT"',
    'printf \'action=%s\\n\' "$ACTION" >> "$GITHUB_OUTPUT"',
  ].join("\n");
}

function buildSstStepRun(execPrefix: "bunx" | "npx"): string {
  return [
    "set -eu",
    'case "$ACTION" in',
    "  deploy)",
    `    ${execPrefix} sst deploy --stage "$STAGE"`,
    "    ;;",
    "  remove)",
    `    ${execPrefix} sst remove --stage "$STAGE"`,
    "    ;;",
    "  diff)",
    `    ${execPrefix} sst diff --stage "$STAGE"`,
    "    ;;",
    "  oidc-probe)",
    `    node ${OIDC_CLAIMS_SCRIPT_FILE}`,
    "    ;;",
    "  *)",
    "    printf 'Unsupported workflow action.\\n' >&2",
    "    exit 1",
    "    ;;",
    "esac",
  ].join("\n");
}

/**
 * Generates the YAML source for `.github/workflows/deploy.yml`.
 *
 * Security design:
 * - No `${{ ... }}` expression is ever interpolated inside a `run:` block. All dynamic
 *   GitHub context values (`github.event_name`, `github.ref`, `github.event.pull_request.number`,
 *   `inputs.stage`, `inputs.action`, etc.) are passed via step `env:` mappings and read from
 *   environment variables in POSIX shell, preventing script injection from untrusted branch names,
 *   PR titles, or manual inputs (https://docs.github.com/en/actions/security-for-github-actions/security-hardening-your-deployments/about-security-hardening-with-github-actions#understanding-the-risk-of-script-injections).
 * - Pull requests from forked repositories run the `check` job (install + typecheck) but skip the
 *   `deploy` job because GitHub Actions withholds secrets and `id-token: write` OIDC tokens on
 *   `pull_request` workflows triggered from forks.
 */
export function deployWorkflowYaml(options: DeployOptions): string {
  const parsed = DeployOptions.parse(options);
  const {
    appName,
    defaultBranch,
    nodeVersion,
    packageManager,
    awsRegion,
    providers,
    reportUrlVariable,
    automatic,
  } = parsed;
  const aws = providers.includes("aws");
  // Without a list, a stack on Cloudflare keeps the secrets it always needed.
  const secrets = [
    ...new Set(
      parsed.credentials.length === 0 && providers.includes("cloudflare")
        ? CLOUDFLARE_SECRETS
        : parsed.credentials,
    ),
  ];
  const withSecrets = secrets.length > 0;
  const useEnvironment = withSecrets && (parsed.environments ?? !aws);
  const diffGate = parsed.diffGate;
  const secretsPlace = useEnvironment
    ? "this repository environment (Settings, Environments)"
    : "this repository (Settings, Secrets and variables, Actions)";
  if (aws && awsRegion === undefined)
    throw new Error("Invalid awsRegion: a stack that deploys to AWS needs one.");

  const execPrefix = packageManager === "bun" ? "bunx" : "npx";
  // Install exactly what the lockfile says, so a deploy never runs a package version nobody reviewed. A project
  // that has no lockfile yet (its first deploy) gets a plain install, which is what writes one.
  const installCmd =
    packageManager === "bun"
      ? "if [ -f bun.lock ] || [ -f bun.lockb ]; then bun install --frozen-lockfile; else bun install; fi"
      : "if [ -f package-lock.json ]; then npm ci; else npm install; fi";
  const installScript = indentBlock(installDependenciesScript(installCmd), 10);
  const setupBunStep =
    packageManager === "bun"
      ? ["      - name: Set up Bun", `        uses: ${pin("setupBun")}`].join("\n")
      : "";

  // The OIDC probe inspects the claims AWS sees; without AWS there is nothing for it to inspect.
  const actionOptionsYaml = WORKFLOW_ACTIONS.filter((a) => aws || a !== "oidc-probe")
    .map((a) => `          - ${a}`)
    .join("\n");
  const checkContextRun = indentBlock(buildContextStepRun(), 10);
  const sstStepRun = indentBlock(buildSstStepRun(execPrefix), 10);
  const roleSessionName = `ezzo-low-${appName}`.slice(0, 64);
  const checkoutRefExpr = ghExpr(
    `(github.event_name == 'pull_request' && github.event.action == 'closed' && '${defaultBranch}') || ''`,
  );

  const awsStep: string[] = aws
    ? [
        "      - name: Configure AWS credentials",
        "        if: needs.check.outputs.action != 'oidc-probe'",
        `        uses: ${pin("configureAwsCredentials")}`,
        "        with:",
        `          role-to-assume: ${ghExpr(`vars.${AWS_ROLE_ARN}`)}`,
        `          aws-region: ${awsRegion}`,
        `          role-session-name: ${roleSessionName}`,
        "",
      ]
    : [];
  const credentialsStep: string[] = withSecrets
    ? [
        "      # Fail early, and say what is missing, instead of a provider error from the middle of a deploy.",
        "      # The values are only tested here, never printed.",
        "      - name: Check provider credentials",
        "        env:",
        ...secrets.map((name) => `          ${name}: ${ghExpr(`secrets.${name}`)}`),
        "        run: |",
        '          missing=""',
        ...secrets.map((name) => `          [ -n "$${name}" ] || missing="$missing ${name}"`),
        '          if [ -n "$missing" ]; then',
        `            printf '::error title=Provider credentials missing::Set these secrets in ${secretsPlace}, then run again:%s\\n' "$missing"`,
        "            exit 1",
        "          fi",
        "",
      ]
    : [];

  // Which runs may deploy: not a pull request from a fork (no secrets there), and with AWS only once a role is set up.
  const mayDeploy = aws
    ? `vars.${AWS_ROLE_ARN} != '' && (github.event_name != 'pull_request' || github.event.pull_request.head.repo.fork == false)`
    : "github.event_name != 'pull_request' || github.event.pull_request.head.repo.fork == false";

  // The diff job: what a deploy would change, in the run's summary, before the deploy job starts. It only reads (sst
  // diff), has the same credentials as the deploy and no more, and runs in `preview` when there are environments (so
  // it never waits for the approval that `production` can ask for: that is the point).
  const diffJob: string[] = diffGate
    ? [
        "  diff:",
        "    name: Preview changes",
        "    needs: check",
        "    runs-on: ubuntu-latest",
        "    # Only before a deploy. What the deploy would change is in this run's summary, so it can be read",
        "    # before the deploy job starts (and before an approval, when production asks for one).",
        `    if: needs.check.outputs.action == 'deploy' && (${mayDeploy})`,
        ...(useEnvironment
          ? [
              "    # Uses the preview environment's secrets for every stage: it never waits for production's approval.",
              "    environment: preview",
            ]
          : []),
        "    concurrency:",
        `      group: diff-${ghExpr("needs.check.outputs.stage")}`,
        "      cancel-in-progress: false",
        "    steps:",
        "      - name: Checkout repository",
        `        uses: ${pin("checkout")}`,
        "        with:",
        `          ref: ${checkoutRefExpr}`,
        "",
        "      - name: Set up Node.js",
        `        uses: ${pin("setupNode")}`,
        "        with:",
        `          node-version: "${nodeVersion}"`,
        ...(setupBunStep ? ["", setupBunStep] : []),
        "",
        "      - name: Install dependencies",
        "        run: |",
        installScript,
        "",
        ...awsStep.filter((l) => l !== "        if: needs.check.outputs.action != 'oidc-probe'"),
        ...credentialsStep,
        "      - name: Show what would change",
        "        env:",
        `          STAGE: ${ghExpr("needs.check.outputs.stage")}`,
        ...secrets.map((name) => `          ${name}: ${ghExpr(`secrets.${name}`)}`),
        "        run: |",
        "          status=0",
        `          ${execPrefix} sst diff --stage "$STAGE" > "$RUNNER_TEMP/diff.txt" 2>&1 || status=$?`,
        "          {",
        "            printf '## What a deploy of %s would change\\n\\n' \"$STAGE\"",
        "            printf '```\\n'",
        '            cat "$RUNNER_TEMP/diff.txt"',
        "            printf '\\n```\\n'",
        '          } >> "$GITHUB_STEP_SUMMARY"',
        '          cat "$RUNNER_TEMP/diff.txt"',
        '          exit "$status"',
        "",
      ]
    : [];

  const lines = [
    `# Generated by @ezzo-low/deploy for ${appName}.`,
    ...(aws
      ? [
          "# Deploys run in this repository's GitHub Actions using short-lived AWS OIDC credentials.",
          '# To run the OIDC claim probe: open the Actions tab, select this workflow, click "Run workflow", and choose action "oidc-probe".',
        ]
      : []),
    ...(withSecrets
      ? [
          "# Provider credentials are secrets of the 'production' and 'preview' environments of this repository.",
          "# They are handed only to the step that runs SST, never to the steps that install packages.",
        ]
      : []),
    `name: Deploy ${appName}`,
    "# The run name says what ran on which stage, so the expiry workflow can tell previews apart.",
    `run-name: ${ghExpr("github.event_name == 'workflow_dispatch' && format('{0} {1}', inputs.action, inputs.stage) || format('{0} {1}', github.event_name, github.ref_name)")}`,
    "",
    "on:",
    ...(automatic
      ? [
          "  push:",
          "    branches:",
          `      - ${defaultBranch}`,
          "  pull_request:",
          "    types:",
          "      - opened",
          "      - synchronize",
          "      - reopened",
          "      - closed",
        ]
      : ["  # Nothing here deploys by itself: a push or a pull request never starts a deploy."]),
    "  workflow_dispatch:",
    "    inputs:",
    "      action:",
    "        description: SST operation to run against the target stage",
    "        required: true",
    "        default: deploy",
    "        type: choice",
    "        options:",
    actionOptionsYaml,
    "      stage:",
    "        description: Target stage name (lowercase a-z0-9-, max 20 chars, no leading or trailing hyphen)",
    "        required: true",
    "        default: dev",
    "        type: string",
    "",
    "# Minimal explicit permissions:",
    "# - contents: read to check out the repository",
    "# - id-token: write to request short-lived OIDC tokens for AWS STS and platform reporting",
    "permissions:",
    "  contents: read",
    "  id-token: write",
    "",
    "jobs:",
    "  check:",
    "    name: Check",
    "    runs-on: ubuntu-latest",
    "    outputs:",
    `      stage: ${ghExpr("steps.context.outputs.stage")}`,
    `      action: ${ghExpr("steps.context.outputs.action")}`,
    "    steps:",
    "      # On pull_request closed, refs/pull/<n>/merge can be missing or stale, which would",
    "      # fail checkout and leave the PR stage deployed. Check out the default branch instead",
    "      # (passing '' on all other events keeps actions/checkout's default ref behaviour).",
    "      # Assumption: the SST config on the default branch can remove the stage; what breaks",
    "      # if that assumption is wrong is removing a stage created by a PR that itself changed",
    "      # the SST config without merging.",
    "      - name: Checkout repository",
    `        uses: ${pin("checkout")}`,
    "        with:",
    `          ref: ${checkoutRefExpr}`,
    "",
    "      - name: Resolve and validate stage and action",
    "        id: context",
    "        env:",
    `          EVENT_NAME: ${ghExpr("github.event_name")}`,
    `          GIT_REF: ${ghExpr("github.ref")}`,
    `          DEFAULT_BRANCH: ${defaultBranch}`,
    `          PR_NUMBER: ${ghExpr("github.event.pull_request.number")}`,
    `          PR_ACTION: ${ghExpr("github.event.action")}`,
    `          DISPATCH_STAGE: ${ghExpr("inputs.stage")}`,
    `          DISPATCH_ACTION: ${ghExpr("inputs.action")}`,
    "        run: |",
    checkContextRun,
    "",
    "      - name: Set up Node.js",
    `        uses: ${pin("setupNode")}`,
    "        with:",
    `          node-version: "${nodeVersion}"`,
    ...(setupBunStep ? ["", setupBunStep] : []),
    "",
    ...(parsed.securityScript
      ? [
          "      # Before anything is installed or run: refuse to deploy a stack that answers the internet without sign-in.",
          "      # Removing a stack is never refused, so only a deploy is checked.",
          "      - name: Check security",
          "        if: steps.context.outputs.action == 'deploy'",
          `        run: node ${SECURITY_SCRIPT_FILE}`,
          "",
        ]
      : []),
    "      - name: Install dependencies",
    "        run: |",
    installScript,
    "",
    "      # SST writes .sst/platform/config.d.ts referenced by sst.config.ts only when",
    "      # `sst install` runs (no AWS credentials needed).",
    "      - name: SST generates its type definitions on install",
    `        run: ${execPrefix} sst install`,
    "",
    "      - name: Typecheck",
    `        run: if [ -f tsconfig.json ]; then ${execPrefix} tsc --noEmit; else printf 'No tsconfig.json found; skipping typecheck.\\n'; fi`,
    "",
    ...(aws
      ? [
          "      - name: Inspect OIDC claims when AWS is not connected",
          `        if: github.event_name == 'workflow_dispatch' && steps.context.outputs.action == 'oidc-probe' && vars.${AWS_ROLE_ARN} == ''`,
          `        run: node ${OIDC_CLAIMS_SCRIPT_FILE}`,
          "",
          "      # A person asked for a deploy or remove, so a green run that did nothing would mislead them (and",
          "      # the expiry workflow would think the stage was removed). Fail loudly instead.",
          "      - name: Fail a requested deploy or remove when AWS is not connected",
          `        if: github.event_name == 'workflow_dispatch' && steps.context.outputs.action != 'oidc-probe' && vars.${AWS_ROLE_ARN} == ''`,
          `        run: printf '::error title=AWS not connected::Repository variable ${AWS_ROLE_ARN} is not set, so nothing was deployed or removed.\\n'; exit 1`,
          "",
          "      - name: Notice when AWS is not connected",
          `        if: vars.${AWS_ROLE_ARN} == ''`,
          `        run: printf '::notice title=AWS not connected::Repository variable ${AWS_ROLE_ARN} is not set; skipping the deploy job so this check run stays green.\\n'`,
          "",
        ]
      : []),
    "      # Pull requests from forks do not receive secrets or OIDC id-token write access",
    "      # in GitHub Actions, so fork PRs run Check only and skip the Deploy job.",
    "      - name: Notice when pull request is from a fork",
    "        if: github.event_name == 'pull_request' && github.event.pull_request.head.repo.fork == true",
    "        run: printf '::notice title=Fork pull request::Deploy is skipped for pull requests from forks because secrets and OIDC tokens are not available to fork workflows.\\n'",
    "",
    ...diffJob,
    "  deploy:",
    "    name: Deploy",
    `    needs: ${diffGate ? "[check, diff]" : "check"}`,
    "    runs-on: ubuntu-latest",
    ...(diffGate
      ? [
          "    # After the diff (or without it, when the action is not a deploy), unless it failed or was cancelled.",
          `    if: ${ghExpr(`!cancelled() && needs.check.result == 'success' && (needs.diff.result == 'success' || needs.diff.result == 'skipped') && (${mayDeploy})`)}`,
        ]
      : aws
        ? [
            "    # Skip when AWS_ROLE_ARN is not configured yet (keeps newly created repos green)",
            "    # and skip on pull requests from forks (where OIDC tokens and secrets are unavailable).",
            `    if: ${mayDeploy}`,
          ]
        : [
            "    # Skip on pull requests from forks (where secrets are unavailable).",
            `    if: ${mayDeploy}`,
          ]),
    ...(useEnvironment
      ? [
          "    # The environment holds the provider secrets. Give 'production' required reviewers on GitHub and a",
          "    # deploy of the production stage waits for an approval; every other stage uses 'preview'.",
          `    environment: ${ghExpr(`needs.check.outputs.stage == '${CLOUDFLARE_ENVIRONMENTS.production}' && '${CLOUDFLARE_ENVIRONMENTS.production}' || '${CLOUDFLARE_ENVIRONMENTS.other}'`)}`,
        ]
      : []),
    "    # Serialize runs per stage so two deploys of the same stage never race.",
    "    # cancel-in-progress is false because cancelling an in-flight SST/Pulumi update mid-way",
    "    # can leave cloud resources partially updated or leave the Pulumi state lock held;",
    "    # GitHub Actions queues at most one pending run per group when rapid PR commits arrive.",
    "    concurrency:",
    `      group: deploy-${ghExpr("needs.check.outputs.stage")}`,
    "      cancel-in-progress: false",
    "    steps:",
    "      # Same closed-PR checkout rule as in Check: use the default branch when removing",
    "      # a closed PR stage because refs/pull/<n>/merge may no longer exist.",
    "      - name: Checkout repository",
    `        uses: ${pin("checkout")}`,
    "        with:",
    `          ref: ${checkoutRefExpr}`,
    "",
    "      - name: Record deploy start time",
    "        id: timing",
    '        run: printf \'started_at=%s\\n\' "$(date -u +"%Y-%m-%dT%H:%M:%SZ")" >> "$GITHUB_OUTPUT"',
    "",
    "      - name: Set up Node.js",
    `        uses: ${pin("setupNode")}`,
    "        with:",
    `          node-version: "${nodeVersion}"`,
    ...(setupBunStep ? ["", setupBunStep] : []),
    "",
    "      - name: Install dependencies",
    "        run: |",
    installScript,
    "",
    ...awsStep,
    ...credentialsStep,
    "      - name: Run SST action",
    "        id: sst",
    "        env:",
    `          STAGE: ${ghExpr("needs.check.outputs.stage")}`,
    `          ACTION: ${ghExpr("needs.check.outputs.action")}`,
    ...secrets.map((name) => `          ${name}: ${ghExpr(`secrets.${name}`)}`),
    "        run: |",
    sstStepRun,
    "",
    "      - name: Report deploy result",
    "        if: always()",
    "        env:",
    `          PLATFORM_REPORT_URL: ${ghExpr(`vars.${reportUrlVariable}`)}`,
    `          REPORT_OUT_PATH: ${REPORT_FILE}`,
    `          DEPLOY_STAGE: ${ghExpr("needs.check.outputs.stage")}`,
    `          DEPLOY_ACTION: ${ghExpr("needs.check.outputs.action")}`,
    `          DEPLOY_RESULT: ${ghExpr("steps.sst.outcome")}`,
    `          DEPLOY_STARTED_AT: ${ghExpr("steps.timing.outputs.started_at")}`,
    `        run: node ${REPORT_SCRIPT_FILE}`,
    "",
    "      # ezzo-low fetches this with its own GitHub token, so it needs no public address.",
    "      - name: Upload deploy report",
    "        if: always()",
    "        # Reporting must never turn a good deploy red (a full artifact quota, a hiccup).",
    "        continue-on-error: true",
    `        uses: ${pin("uploadArtifact")}`,
    "        with:",
    `          name: ${REPORT_ARTIFACT_PREFIX}${ghExpr("github.run_attempt")}`,
    `          path: ${REPORT_FILE}`,
    "          if-no-files-found: ignore",
    "          # One day: it holds the state export, readable by anyone who can read the repository.",
    "          # ezzo-low deletes it as soon as it has read it.",
    "          retention-days: 1",
    "",
  ];

  return lines.join("\n");
}

/**
 * Generates `.github/workflows/preview-expiry.yml`: an hourly job in the user's own repository that
 * removes `preview-*` stages older than their time limit. It needs only the workflow's own token,
 * so cleanup keeps working when ezzo-low is switched off. Scheduled workflows run from the default
 * branch, and GitHub pauses them in a public repository after 60 days without activity.
 */
export function previewExpiryWorkflowYaml(options: DeployOptions): string {
  const { appName, defaultBranch } = DeployOptions.parse(options);
  return [
    `# Generated by @ezzo-low/deploy for ${appName}.`,
    "# Removes preview stages that are more than 24 hours old, using this repository's own token.",
    `name: Expire previews of ${appName}`,
    "",
    "on:",
    "  schedule:",
    '    - cron: "17 * * * *"',
    "  workflow_dispatch:",
    "",
    "permissions:",
    "  actions: write",
    "  contents: read",
    "",
    "concurrency:",
    "  group: expire-previews",
    "  cancel-in-progress: false",
    "",
    "jobs:",
    "  expire:",
    "    runs-on: ubuntu-latest",
    "    timeout-minutes: 5",
    "    steps:",
    "      - name: Check out the repository",
    `        uses: ${pin("checkout")}`,
    "",
    "      - name: Remove previews past their time limit",
    "        env:",
    `          GH_TOKEN: ${ghExpr("github.token")}`,
    `          DEFAULT_BRANCH: ${defaultBranch}`,
    `          DEPLOY_WORKFLOW: ${WORKFLOW_FILE.split("/").pop()}`,
    `        run: node ${EXPIRY_SCRIPT_FILE}`,
    "",
  ].join("\n");
}

/**
 * Generates the GitHub Actions files committed by the platform into a user's repository:
 * - `.github/workflows/deploy.yml`
 * - `.github/scripts/report.mjs`
 * - `.github/scripts/oidc-claims.mjs`
 * - `.github/workflows/preview-expiry.yml` and `.github/scripts/expire-previews.mjs`
 *
 * Pure function with no filesystem or network access; safe in browser and Cloudflare Worker runtimes.
 * Throws a descriptive `Error` if `options` fails validation.
 */
export function deployFiles(options: DeployOptions): Files {
  const workflowYaml = deployWorkflowYaml(options);
  return {
    [WORKFLOW_FILE]: workflowYaml,
    ...(options.securityScript ? { [SECURITY_SCRIPT_FILE]: options.securityScript } : {}),
    [REPORT_SCRIPT_FILE]: reportScriptSource(),
    [OIDC_CLAIMS_SCRIPT_FILE]: oidcClaimsScriptSource(),
    [EXPIRY_WORKFLOW_FILE]: previewExpiryWorkflowYaml(options),
    [EXPIRY_SCRIPT_FILE]: expirePreviewsScriptSource(),
  };
}

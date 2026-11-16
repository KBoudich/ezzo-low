import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import {
  type ActionInput,
  actionFor,
  deployFiles,
  ReportPayload,
  type StageInput,
  stageFor,
  validateStage,
  WORKFLOW_FILE,
} from "../src";

const WorkflowContextExtract = z.object({
  jobs: z.object({
    check: z.object({
      steps: z.array(
        z.object({
          id: z.string().optional(),
          run: z.string().optional(),
        }),
      ),
    }),
  }),
});

/**
 * Extracts the actual `Resolve and validate stage and action` step `run:` block from
 * the generated `.github/workflows/deploy.yml` and executes it in POSIX `sh`.
 */
function runWorkflowContextShell(env: Record<string, string | undefined>): {
  status: number | null;
  stage?: string;
  action?: string;
  stderr: string;
} {
  const files = deployFiles({
    appName: "orders-app",
    defaultBranch: "main",
    packageManager: "bun",
    awsRegion: "eu-west-1",
  });
  const parsed = WorkflowContextExtract.parse(parseYaml(files[WORKFLOW_FILE] ?? ""));
  const contextStep = parsed.jobs.check.steps.find((s) => s.id === "context");
  if (!contextStep?.run) {
    throw new Error("Context step run script not found in generated workflow.");
  }

  const dir = mkdtempSync(join(tmpdir(), "ezzo-stage-test-"));
  const outputFile = join(dir, "github_output.txt");
  writeFileSync(outputFile, "", "utf8");

  try {
    const childEnv: Record<string, string> = {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      GITHUB_OUTPUT: outputFile,
    };
    for (const [k, v] of Object.entries(env)) {
      if (v !== undefined) {
        childEnv[k] = v;
      }
    }

    const result = spawnSync("sh", ["-c", contextStep.run], {
      env: childEnv,
      encoding: "utf8",
    });

    const outLines = readFileSync(outputFile, "utf8")
      .split("\n")
      .filter((l) => l.length > 0);
    const outputs = Object.fromEntries(
      outLines.map((line) => {
        const eq = line.indexOf("=");
        return [line.slice(0, eq), line.slice(eq + 1)];
      }),
    );

    return {
      status: result.status,
      stage: outputs.stage,
      action: outputs.action,
      stderr: result.stderr ?? "",
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("stage computation and agreement with the workflow shell script", () => {
  test("computes the exact same stage name or rejection across a table of valid and invalid cases", () => {
    const cases: Array<{
      label: string;
      input: StageInput;
      actionInput?: ActionInput;
      expectedStage: string | null;
      expectedAction?: string;
    }> = [
      {
        label: "push to default branch deploys production",
        input: { event: "push", ref: "refs/heads/main", defaultBranch: "main" },
        expectedStage: "production",
        expectedAction: "deploy",
      },
      {
        label: "push without ref defaults to production",
        input: { event: "push" },
        expectedStage: "production",
        expectedAction: "deploy",
      },
      {
        label: "push to a tag ref is rejected",
        input: { event: "push", ref: "refs/tags/v1.0.0", defaultBranch: "main" },
        expectedStage: null,
      },
      {
        label: "push to a non-default branch when defaultBranch is specified is rejected",
        input: { event: "push", ref: "refs/heads/feature-x", defaultBranch: "main" },
        expectedStage: null,
      },
      {
        label: "push with empty string ref is rejected",
        input: { event: "push", ref: "", defaultBranch: "main" },
        expectedStage: null,
      },
      {
        label: "pull_request opened deploys pr-<number>",
        input: { event: "pull_request", prNumber: 42 },
        actionInput: { event: "pull_request", prAction: "opened" },
        expectedStage: "pr-42",
        expectedAction: "deploy",
      },
      {
        label: "pull_request closed removes pr-<number>",
        input: { event: "pull_request", prNumber: "108" },
        actionInput: { event: "pull_request", prAction: "closed" },
        expectedStage: "pr-108",
        expectedAction: "remove",
      },
      {
        label: "pull_request missing prNumber is rejected",
        input: { event: "pull_request" },
        expectedStage: null,
      },
      {
        label: "pull_request with zero prNumber is rejected",
        input: { event: "pull_request", prNumber: 0 },
        expectedStage: null,
      },
      {
        label: "pull_request with leading-zero prNumber is rejected",
        input: { event: "pull_request", prNumber: "07" },
        expectedStage: null,
      },
      {
        label: "pull_request with non-numeric prNumber is rejected",
        input: { event: "pull_request", prNumber: "12abc" },
        expectedStage: null,
      },
      {
        label: "pull_request whose stage exceeds 20 characters is rejected",
        input: { event: "pull_request", prNumber: "123456789012345678" },
        expectedStage: null,
      },
      {
        label: "workflow_dispatch accepts a valid hyphenated test stage",
        input: { event: "workflow_dispatch", dispatchStage: "alice-dev-1" },
        actionInput: { event: "workflow_dispatch", dispatchAction: "deploy" },
        expectedStage: "alice-dev-1",
        expectedAction: "deploy",
      },
      {
        label: "workflow_dispatch accepts a single-character stage",
        input: { event: "workflow_dispatch", dispatchStage: "a" },
        actionInput: { event: "workflow_dispatch", dispatchAction: "diff" },
        expectedStage: "a",
        expectedAction: "diff",
      },
      {
        label: "workflow_dispatch accepts a 20-character stage at the boundary",
        input: { event: "workflow_dispatch", dispatchStage: "a234567890123456789z" },
        actionInput: { event: "workflow_dispatch", dispatchAction: "oidc-probe" },
        expectedStage: "a234567890123456789z",
        expectedAction: "oidc-probe",
      },
      {
        label: "workflow_dispatch rejects a 21-character stage",
        input: { event: "workflow_dispatch", dispatchStage: "a2345678901234567890z" },
        expectedStage: null,
      },
      {
        label: "workflow_dispatch rejects uppercase characters without silently lowercasing",
        input: { event: "workflow_dispatch", dispatchStage: "Staging" },
        expectedStage: null,
      },
      {
        label: "workflow_dispatch rejects leading hyphen",
        input: { event: "workflow_dispatch", dispatchStage: "-staging" },
        expectedStage: null,
      },
      {
        label: "workflow_dispatch rejects trailing hyphen",
        input: { event: "workflow_dispatch", dispatchStage: "staging-" },
        expectedStage: null,
      },
      {
        label: "workflow_dispatch rejects underscores and spaces",
        input: { event: "workflow_dispatch", dispatchStage: "my_stage 1" },
        expectedStage: null,
      },
      {
        label: "workflow_dispatch rejects shell metacharacters and command substitutions",
        input: { event: "workflow_dispatch", dispatchStage: "$(whoami)" },
        expectedStage: null,
      },
      {
        label: "workflow_dispatch rejects echo-flag-like stage names (-n)",
        input: { event: "workflow_dispatch", dispatchStage: "-n" },
        expectedStage: null,
      },
      {
        label: "workflow_dispatch rejects empty dispatchStage",
        input: { event: "workflow_dispatch", dispatchStage: "" },
        expectedStage: null,
      },
      {
        label: "unsupported event type is rejected",
        input: { event: "schedule" },
        expectedStage: null,
      },
    ];

    for (const c of cases) {
      const shellEnv: Record<string, string | undefined> = {
        EVENT_NAME: c.input.event,
        GIT_REF: c.input.ref,
        DEFAULT_BRANCH: c.input.defaultBranch,
        PR_NUMBER: c.input.prNumber !== undefined ? String(c.input.prNumber) : undefined,
        PR_ACTION: c.actionInput?.prAction ?? "opened",
        DISPATCH_STAGE: c.input.dispatchStage,
        DISPATCH_ACTION: c.actionInput?.dispatchAction ?? "deploy",
      };

      const shellResult = runWorkflowContextShell(shellEnv);

      if (c.expectedStage !== null) {
        expect(stageFor(c.input)).toBe(c.expectedStage);
        expect(shellResult.status).toBe(0);
        expect(shellResult.stage).toBe(c.expectedStage);

        if (c.actionInput && c.expectedAction) {
          expect(actionFor(c.actionInput)).toBe(c.expectedAction as ReturnType<typeof actionFor>);
          expect(shellResult.action).toBe(c.expectedAction);
        }
      } else {
        expect(() => stageFor(c.input)).toThrow();
        expect(shellResult.status).not.toBe(0);
        expect(shellResult.stderr.length).toBeGreaterThan(0);
      }
    }
  });
});

describe("secret non-disclosure and self-reported payload documentation", () => {
  test("never includes a token or key given to stageFor, validateStage, actionFor, deployFiles, or ReportPayload in any thrown error message", () => {
    const fakeSecret = "SECRET_TOKEN_PROBE_9f8e7d6c5b4a3210_DO_NOT_ECHO";

    const ThrowingCalls: Array<() => unknown> = [
      () => validateStage(fakeSecret),
      () => stageFor({ event: "workflow_dispatch", dispatchStage: fakeSecret }),
      () => stageFor({ event: fakeSecret }),
      () => stageFor({ event: "pull_request", prNumber: fakeSecret }),
      () => actionFor({ event: "workflow_dispatch", dispatchAction: fakeSecret }),
      () => actionFor({ event: "pull_request", prAction: fakeSecret }),
      () =>
        deployFiles({
          appName: `${fakeSecret}!invalid`,
          defaultBranch: "main",
          packageManager: "bun",
          awsRegion: "eu-west-1",
        }),
      () =>
        deployFiles({
          appName: "orders",
          defaultBranch: `${fakeSecret}..bad`,
          packageManager: "bun",
          awsRegion: "eu-west-1",
        }),
      () =>
        deployFiles({
          appName: "orders",
          defaultBranch: "main",
          packageManager: "bun",
          awsRegion: fakeSecret,
        }),
      () =>
        deployFiles({
          appName: "orders",
          defaultBranch: "main",
          packageManager: "bun",
          awsRegion: "eu-west-1",
          reportUrlVariable: `${fakeSecret}-bad`,
        }),
      () =>
        ReportPayload.parse({
          version: 1,
          repo: { owner: `${fakeSecret}/bad`, name: `${fakeSecret}$bad` },
          runId: fakeSecret,
          runAttempt: fakeSecret,
          sha: fakeSecret,
          ref: fakeSecret,
          stage: fakeSecret,
          action: fakeSecret,
          result: fakeSecret,
          outputs: {},
          stateExportSkipped: fakeSecret,
          startedAt: fakeSecret,
          finishedAt: fakeSecret,
        }),
    ];

    for (const call of ThrowingCalls) {
      let caughtError: Error | undefined;
      try {
        call();
      } catch (err) {
        caughtError = err instanceof Error ? err : new Error(String(err));
      }
      expect(caughtError).toBeDefined();
      expect(caughtError?.message).not.toContain(fakeSecret);
    }
  });

  test("labels self-reported fields in the ReportPayload doc comment and states the required OIDC token claim comparisons", () => {
    const payloadSource = readFileSync(join(import.meta.dir, "..", "src", "payload.ts"), "utf8");
    const docCommentMatch = payloadSource.match(
      /\/\*\*[\s\S]*?\*\/\s*export const ReportPayload\b/,
    );
    expect(docCommentMatch).not.toBeNull();
    const docComment = docCommentMatch?.[0] ?? "";

    expect(docComment).toContain("self-reported");
    for (const selfReportedField of ["repo", "runId", "sha", "ref", "stage"]) {
      expect(docComment).toContain(`\`${selfReportedField}\``);
    }
    for (const oidcClaim of ["repository", "repository_id", "run_id", "sha", "ref"]) {
      expect(docComment).toContain(`\`${oidcClaim}\``);
    }
  });
});

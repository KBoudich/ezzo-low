import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Ajv from "ajv";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import {
  AWS_ROLE_ARN,
  CLOUDFLARE_ENVIRONMENTS,
  CLOUDFLARE_SECRETS,
  type DeployOptions,
  deployFiles as deployFilesWith,
  EXPIRY_SCRIPT_FILE,
  EXPIRY_WORKFLOW_FILE,
  OIDC_CLAIMS_SCRIPT_FILE,
  PINNED_ACTIONS,
  REPORT_SCRIPT_FILE,
  WORKFLOW_FILE,
} from "../src";
import workflowSchema from "./schemas/github-workflow.json";

/**
 * Most tests look at the workflow that deploys on its own (a push, a pull request, or a manual run), so they ask for
 * it. The default, which only runs when someone starts it, has its own tests at the end.
 */
const deployFiles = (options: DeployOptions) => deployFilesWith({ automatic: true, ...options });

import { GITHUB_WORKFLOW_SCHEMA_SOURCE } from "./schemas/github-workflow.source";

const WorkflowStep = z.object({
  name: z.string().optional(),
  id: z.string().optional(),
  if: z.string().optional(),
  uses: z.string().optional(),
  run: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
  with: z.record(z.string(), z.unknown()).optional(),
});

const WorkflowJob = z.object({
  name: z.string().optional(),
  needs: z.union([z.string(), z.array(z.string())]).optional(),
  "runs-on": z.string(),
  if: z.string().optional(),
  outputs: z.record(z.string(), z.string()).optional(),
  concurrency: z
    .object({
      group: z.string(),
      "cancel-in-progress": z.boolean(),
    })
    .optional(),
  steps: z.array(WorkflowStep),
});

const ParsedWorkflow = z.object({
  name: z.string(),
  on: z.object({
    push: z.object({
      branches: z.array(z.string()),
    }),
    pull_request: z.object({
      types: z.array(z.string()),
    }),
    workflow_dispatch: z.object({
      inputs: z.object({
        action: z.object({
          type: z.literal("choice"),
          required: z.boolean(),
          options: z.array(z.string()),
        }),
        stage: z.object({
          type: z.literal("string"),
          required: z.boolean(),
        }),
      }),
    }),
  }),
  permissions: z.record(z.string(), z.string()),
  jobs: z.object({
    check: WorkflowJob,
    deploy: WorkflowJob,
  }),
});

/** Formats a GitHub Actions `${{ ... }}` expression string for test assertions. */
function ghExpr(expr: string): string {
  return `$${`{{ ${expr} }}`}`;
}

/**
 * Scans every `run:` script in a parsed workflow for forbidden GitHub Actions expression
 * interpolations (`${{ github.event.`, `${{ github.head_ref`, `${{ inputs.`, or any `${{`).
 */
function findUnsafeRunExpressions(workflowYaml: string): string[] {
  const doc = ParsedWorkflow.parse(parseYaml(workflowYaml));
  const violations: string[] = [];
  const forbiddenPatterns = ["${{ github.event.", "${{ github.head_ref", "${{ inputs.", "${{"];

  for (const [jobName, job] of Object.entries(doc.jobs)) {
    for (const step of job.steps) {
      if (!step.run) continue;
      for (const pattern of forbiddenPatterns) {
        if (step.run.includes(pattern)) {
          violations.push(`${jobName} -> ${step.name ?? "unnamed"}: contains ${pattern}`);
        }
      }
    }
  }
  return violations;
}

describe("generated file map and schema validation", () => {
  test("returns the workflows and helper scripts at their expected repository paths", () => {
    const files = deployFiles({
      appName: "orders-app",
      defaultBranch: "main",
      packageManager: "bun",
      awsRegion: "eu-west-1",
    });

    expect(Object.keys(files).sort()).toEqual(
      [
        WORKFLOW_FILE,
        REPORT_SCRIPT_FILE,
        OIDC_CLAIMS_SCRIPT_FILE,
        EXPIRY_WORKFLOW_FILE,
        EXPIRY_SCRIPT_FILE,
      ].sort(),
    );
    expect(GITHUB_WORKFLOW_SCHEMA_SOURCE.url).toBe(
      "https://json.schemastore.org/github-workflow.json",
    );
    // Top-of-file comment explains how to trigger the oidc-probe workflow_dispatch action.
    const headerLines = (files[WORKFLOW_FILE] ?? "").split("\n").slice(0, 6).join("\n");
    expect(headerLines).toContain("Actions tab");
    expect(headerLines).toContain("oidc-probe");
  });

  test("validates the generated workflow YAML against the vendored SchemaStore GitHub workflow schema", () => {
    const ajv = new Ajv({ strict: false, allErrors: true });
    const validate = ajv.compile(workflowSchema);

    for (const packageManager of ["bun", "npm"] as const) {
      const files = deployFiles({
        appName: "orders-app",
        defaultBranch: "main",
        nodeVersion: "22",
        packageManager,
        awsRegion: "eu-west-1",
        reportUrlVariable: "CUSTOM_REPORT_ENDPOINT",
        securityScript: "// check\n",
      });

      for (const file of [WORKFLOW_FILE, EXPIRY_WORKFLOW_FILE]) {
        const parsed = parseYaml(files[file] ?? "");
        const valid = validate(parsed);
        expect(validate.errors).toBeNull();
        expect(valid).toBe(true);
      }
    }
  });

  test("the expiry workflow runs hourly and on demand with only the permissions it needs", () => {
    const files = deployFiles({
      appName: "orders-app",
      defaultBranch: "trunk",
      packageManager: "bun",
      awsRegion: "eu-west-1",
    });
    const wf = parseYaml(files[EXPIRY_WORKFLOW_FILE] ?? "") as {
      on: { schedule: { cron: string }[]; workflow_dispatch: unknown };
      permissions: Record<string, string>;
      jobs: { expire: { steps: { env?: Record<string, string>; run?: string }[] } };
    };
    expect(wf.on.schedule).toHaveLength(1);
    expect(wf.on).toHaveProperty("workflow_dispatch");
    // It dispatches the deploy workflow, so it needs actions: write, and nothing else beyond reading.
    expect(wf.permissions).toEqual({ actions: "write", contents: "read" });
    const step = wf.jobs.expire.steps.find((s) => s.run);
    expect(step?.run).toBe(`node ${EXPIRY_SCRIPT_FILE}`);
    expect(step?.env?.DEFAULT_BRANCH).toBe("trunk");
    expect(step?.env?.GH_TOKEN).toBe(ghExpr("github.token"));
    expect(step?.env?.DEPLOY_WORKFLOW).toBe("deploy.yml");
    // No expression is interpolated into the run line.
    expect(step?.run).not.toContain("${{");
  });
});

describe("workflow triggers, permissions, jobs, and concurrency", () => {
  test("configures push, pull_request, and workflow_dispatch triggers and minimal top-level permissions", () => {
    const files = deployFiles({
      appName: "orders-app",
      defaultBranch: "trunk",
      packageManager: "bun",
      awsRegion: "us-east-1",
    });
    const wf = ParsedWorkflow.parse(parseYaml(files[WORKFLOW_FILE] ?? ""));

    expect(wf.on.push.branches).toEqual(["trunk"]);
    expect(wf.on.pull_request.types).toEqual(["opened", "synchronize", "reopened", "closed"]);
    expect(wf.on.workflow_dispatch.inputs.action.options).toEqual([
      "deploy",
      "remove",
      "diff",
      "oidc-probe",
    ]);
    expect(wf.on.workflow_dispatch.inputs.stage.type).toBe("string");

    // Permissions must be minimal and explicit: contents: read and id-token: write only.
    expect(wf.permissions).toEqual({
      contents: "read",
      "id-token": "write",
    });
  });

  test("runs sst install before tsc --noEmit in the check job so SST generates its type definitions first", () => {
    for (const [packageManager, expectedCmd] of [
      ["bun", "bunx sst install"],
      ["npm", "npx sst install"],
    ] as const) {
      const files = deployFiles({
        appName: "orders-app",
        defaultBranch: "main",
        packageManager,
        awsRegion: "eu-west-1",
      });
      const wf = ParsedWorkflow.parse(parseYaml(files[WORKFLOW_FILE] ?? ""));
      const steps = wf.jobs.check.steps;

      const installDepsIndex = steps.findIndex((s) => s.name === "Install dependencies");
      const sstInstallIndex = steps.findIndex((s) => s.run?.includes("sst install"));
      const tscIndex = steps.findIndex((s) => s.run?.includes("tsc --noEmit"));

      expect(installDepsIndex).toBeGreaterThanOrEqual(0);
      expect(sstInstallIndex).toBeGreaterThan(installDepsIndex);
      expect(tscIndex).toBeGreaterThan(sstInstallIndex);

      const sstInstallStep = steps[sstInstallIndex];
      expect(sstInstallStep?.name).toContain("SST generates its type definitions on install");
      expect(sstInstallStep?.run).toBe(expectedCmd);
    }
  });

  test("checks out the repository default branch on pull_request closed events and keeps default checkout behaviour on all other events", () => {
    const files = deployFiles({
      appName: "orders-app",
      defaultBranch: "trunk",
      packageManager: "bun",
      awsRegion: "eu-west-1",
    });
    const yamlText = files[WORKFLOW_FILE] ?? "";
    const wf = ParsedWorkflow.parse(parseYaml(yamlText));

    const expectedRefExpr = ghExpr(
      "(github.event_name == 'pull_request' && github.event.action == 'closed' && 'trunk') || ''",
    );

    const checkCheckout = wf.jobs.check.steps.find((s) => s.name === "Checkout repository");
    const deployCheckout = wf.jobs.deploy.steps.find((s) => s.name === "Checkout repository");

    expect(checkCheckout?.uses).toBe(PINNED_ACTIONS.checkout);
    expect(checkCheckout?.with?.ref).toBe(expectedRefExpr);
    expect(deployCheckout?.uses).toBe(PINNED_ACTIONS.checkout);
    expect(deployCheckout?.with?.ref).toBe(expectedRefExpr);

    // Comment must explain the assumption (default branch config can remove the stage)
    // and what breaks if wrong (a stage created by a PR that changed the SST config).
    expect(yamlText).toContain("Assumption: the SST config on the default branch");
    expect(yamlText).toContain("changed");
  });

  test("reuses check job outputs for stage and action in the deploy job without duplicating the shell validation block", () => {
    const files = deployFiles({
      appName: "orders-app",
      defaultBranch: "main",
      packageManager: "bun",
      awsRegion: "eu-west-1",
    });
    const wf = ParsedWorkflow.parse(parseYaml(files[WORKFLOW_FILE] ?? ""));

    expect(wf.jobs.check.outputs).toEqual({
      stage: ghExpr("steps.context.outputs.stage"),
      action: ghExpr("steps.context.outputs.action"),
    });

    // Only the check job should contain the stage/action resolution step.
    const checkContextSteps = wf.jobs.check.steps.filter((s) => s.id === "context");
    const deployContextSteps = wf.jobs.deploy.steps.filter(
      (s) => s.id === "context" || s.run?.includes("EVENT_NAME"),
    );
    expect(checkContextSteps.length).toBe(1);
    expect(deployContextSteps.length).toBe(0);

    // Deploy job records started_at in a tiny step of its own and reads stage/action from needs.check.outputs.
    const timingStep = wf.jobs.deploy.steps.find((s) => s.id === "timing");
    expect(timingStep?.run).toContain("started_at=");
    expect(timingStep?.run?.split("\n").length).toBe(1);

    const awsStep = wf.jobs.deploy.steps.find((s) => s.name === "Configure AWS credentials");
    expect(awsStep?.if).toBe("needs.check.outputs.action != 'oidc-probe'");

    const sstStep = wf.jobs.deploy.steps.find((s) => s.id === "sst");
    expect(sstStep?.env).toEqual({
      STAGE: ghExpr("needs.check.outputs.stage"),
      ACTION: ghExpr("needs.check.outputs.action"),
    });

    const reportStep = wf.jobs.deploy.steps.find((s) => s.name === "Report deploy result");
    expect(reportStep?.env).toMatchObject({
      DEPLOY_STAGE: ghExpr("needs.check.outputs.stage"),
      DEPLOY_ACTION: ghExpr("needs.check.outputs.action"),
      DEPLOY_RESULT: ghExpr("steps.sst.outcome"),
      DEPLOY_STARTED_AT: ghExpr("steps.timing.outputs.started_at"),
    });
  });

  test("separates the AWS-free check job from the OIDC deploy job and emits a notice when AWS is not connected", () => {
    const files = deployFiles({
      appName: "orders-app",
      defaultBranch: "main",
      packageManager: "bun",
      awsRegion: "eu-west-1",
    });
    const wf = ParsedWorkflow.parse(parseYaml(files[WORKFLOW_FILE] ?? ""));

    // Check job must not use configure-aws-credentials and must run tsc --noEmit conditionally.
    const checkUses = wf.jobs.check.steps.map((s) => s.uses).filter(Boolean);
    expect(checkUses).toContain(PINNED_ACTIONS.checkout);
    expect(checkUses).toContain(PINNED_ACTIONS.setupNode);
    expect(checkUses).toContain(PINNED_ACTIONS.setupBun);
    expect(checkUses).not.toContain(PINNED_ACTIONS.configureAwsCredentials);

    const typecheckStep = wf.jobs.check.steps.find((s) => s.name === "Typecheck");
    expect(typecheckStep?.run).toContain("if [ -f tsconfig.json ]");
    expect(typecheckStep?.run).toContain("tsc --noEmit");

    const noticeStep = wf.jobs.check.steps.find(
      (s) => s.name === "Notice when AWS is not connected",
    );
    expect(noticeStep?.if).toBe(`vars.${AWS_ROLE_ARN} == ''`);
    expect(noticeStep?.run).toContain("::notice");

    // Deploy job depends on check, requires AWS_ROLE_ARN, and skips fork pull requests.
    expect(wf.jobs.deploy.needs).toBe("check");
    expect(wf.jobs.deploy.if).toContain(`vars.${AWS_ROLE_ARN} != ''`);
    expect(wf.jobs.deploy.if).toContain("github.event.pull_request.head.repo.fork == false");
  });

  test("serializes deploys per stage without cancelling in-progress deploys and always runs the report step when configured", () => {
    const files = deployFiles({
      appName: "orders-app",
      defaultBranch: "main",
      packageManager: "npm",
      awsRegion: "ap-southeast-1",
    });
    const wf = ParsedWorkflow.parse(parseYaml(files[WORKFLOW_FILE] ?? ""));

    expect(wf.jobs.deploy.concurrency?.["cancel-in-progress"]).toBe(false);
    expect(wf.jobs.deploy.concurrency?.group).toBe(`deploy-${ghExpr("needs.check.outputs.stage")}`);

    // npm projects must not include setup-bun and must use npx.
    const deployUses = wf.jobs.deploy.steps.map((s) => s.uses).filter(Boolean);
    expect(deployUses).not.toContain(PINNED_ACTIONS.setupBun);
    expect(deployUses).toContain(PINNED_ACTIONS.configureAwsCredentials);

    const awsStep = wf.jobs.deploy.steps.find((s) => s.name === "Configure AWS credentials");
    expect(awsStep?.with).toMatchObject({
      "role-to-assume": `\${{ vars.${AWS_ROLE_ARN} }}`,
      "aws-region": "ap-southeast-1",
    });

    const sstStep = wf.jobs.deploy.steps.find((s) => s.id === "sst");
    expect(sstStep?.run).toContain('npx sst deploy --stage "$STAGE"');
    expect(sstStep?.run).toContain('npx sst remove --stage "$STAGE"');
    expect(sstStep?.run).toContain('npx sst diff --stage "$STAGE"');
    expect(sstStep?.run).toContain(`node ${OIDC_CLAIMS_SCRIPT_FILE}`);

    const reportStep = wf.jobs.deploy.steps.find((s) => s.name === "Report deploy result");
    // The report is written and uploaded whether or not a platform address is configured.
    expect(reportStep?.if).toBe("always()");
    expect(reportStep?.run).toBe(`node ${REPORT_SCRIPT_FILE}`);
  });
});

describe("workflow security and runtime compatibility", () => {
  test("never interpolates github.event, github.head_ref, inputs, or any expression inside a run block", () => {
    for (const packageManager of ["bun", "npm"] as const) {
      const files = deployFiles({
        appName: "orders-app",
        defaultBranch: "main",
        packageManager,
        awsRegion: "eu-west-1",
      });
      const yamlText = files[WORKFLOW_FILE] ?? "";
      expect(findUnsafeRunExpressions(yamlText)).toEqual([]);
    }

    // Verify that the scanner detects an unsafe interpolation when one is present.
    const files = deployFiles({
      appName: "orders-app",
      defaultBranch: "main",
      packageManager: "bun",
      awsRegion: "eu-west-1",
    });
    const tampered = (files[WORKFLOW_FILE] ?? "").replace(
      "run: bunx sst install",
      `run: echo ${ghExpr("inputs.stage")} && echo ${ghExpr("github.event.pull_request.title")} && echo ${ghExpr("github.head_ref")}`,
    );
    const detected = findUnsafeRunExpressions(tampered);
    expect(detected.length).toBeGreaterThanOrEqual(3);
  });

  test("pins every third-party action to a full commit, in both workflows", () => {
    const files = deployFiles({
      appName: "orders-app",
      defaultBranch: "main",
      packageManager: "bun",
      awsRegion: "eu-west-1",
    });
    const wf = ParsedWorkflow.parse(parseYaml(files[WORKFLOW_FILE] ?? ""));
    const allSteps = [...wf.jobs.check.steps, ...wf.jobs.deploy.steps];

    for (const step of allSteps) {
      if (step.uses) {
        // A tag can be moved to other code; a commit cannot.
        expect(step.uses).toMatch(/^[a-z0-9-]+\/[a-z0-9-]+@[0-9a-f]{40}$/);
        expect(Object.values(PINNED_ACTIONS)).toContain(
          step.uses as (typeof PINNED_ACTIONS)[keyof typeof PINNED_ACTIONS],
        );
      }
    }
  });

  test("every `uses:` line in both workflows is a commit, with its tag written beside it", () => {
    const files = deployFiles({
      appName: "orders-app",
      defaultBranch: "main",
      packageManager: "bun",
      awsRegion: "eu-west-1",
    });
    for (const file of [WORKFLOW_FILE, EXPIRY_WORKFLOW_FILE]) {
      const lines = (files[file] ?? "").split("\n").filter((l) => /^\s+uses: /.test(l));
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) expect(line).toMatch(/uses: [\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+$/);
    }
  });

  describe("installing dependencies", () => {
    // Runs the real script with a `bun` that only records how it was called.
    const run = (withLock: boolean) => {
      const dir = mkdtempSync(join(tmpdir(), "install-"));
      try {
        mkdirSync(join(dir, "bin"));
        writeFileSync(join(dir, "bin", "bun"), '#!/bin/sh\necho "bun $*" >> "$LOG"\n');
        chmodSync(join(dir, "bin", "bun"), 0o755);
        if (withLock) writeFileSync(join(dir, "bun.lock"), "");
        const script = parseYaml(
          deployFiles({
            appName: "a",
            defaultBranch: "main",
            packageManager: "bun",
            awsRegion: "eu-west-1",
          })[WORKFLOW_FILE] ?? "",
        ).jobs.check.steps.find((st: { name?: string }) => st.name === "Install dependencies")
          .run as string;
        const log = join(dir, "log");
        spawnSync("sh", ["-c", script], {
          cwd: dir,
          env: { PATH: `${join(dir, "bin")}:/usr/bin:/bin`, LOG: log },
        });
        return readFileSync(log, "utf8").trim();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    test("follows the lockfile exactly when there is one", () => {
      expect(run(true)).toBe("bun install --frozen-lockfile");
    });

    test("writes one on a first deploy, when there is none yet", () => {
      expect(run(false)).toBe("bun install");
    });
  });

  test("keeps the package source free of node: imports and Node-only globals for browser and Worker compatibility", () => {
    const srcDir = join(import.meta.dir, "..", "src");
    const files = readdirSync(srcDir).filter((f) => f.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const source = readFileSync(join(srcDir, file), "utf8");
      if (file === "scripts.ts") {
        // scripts.ts returns string literals containing the Node CLI scripts committed to the repo;
        // check the TypeScript module header before `export function`.
        const moduleHeader = source.split("export function")[0] ?? "";
        expect(moduleHeader).not.toContain("node:");
        expect(moduleHeader).not.toMatch(/\bBuffer\b/);
        expect(moduleHeader).not.toMatch(/\bprocess\b/);
        continue;
      }
      expect(source).not.toContain("node:");
      expect(source).not.toMatch(/\bBuffer\b/);
      expect(source).not.toMatch(/\bprocess\b/);
    }
  });

  test("uploads the report as a per-attempt artifact so ezzo-low can fetch it, and names runs by action and stage", () => {
    const files = deployFiles({
      appName: "orders-app",
      defaultBranch: "main",
      packageManager: "npm",
      awsRegion: "eu-west-1",
    });
    const raw = files[WORKFLOW_FILE] ?? "";
    const wf = ParsedWorkflow.parse(parseYaml(raw));
    const steps = wf.jobs.deploy.steps;
    const reportAt = steps.findIndex((s) => s.name === "Report deploy result");
    const upload = steps.find((s) => s.name === "Upload deploy report");
    expect(upload?.uses).toBe(PINNED_ACTIONS.uploadArtifact);
    expect(upload?.if).toBe("always()");
    // After the report step, which writes the file, and one artifact name per attempt: a re-run cannot clash.
    expect(steps.findIndex((s) => s.name === "Upload deploy report")).toBeGreaterThan(reportAt);
    expect(upload?.with?.name).toBe(`ezzo-report-${ghExpr("github.run_attempt")}`);
    expect(upload?.with?.path).toBe("ezzo-report.json");
    // The run name is how the repository's expiry workflow tells previews apart.
    expect(raw).toContain("run-name:");
    expect(raw).toContain("format('{0} {1}', inputs.action, inputs.stage)");
  });

  test("reporting never fails a deploy, keeps the artifact for one day, and a requested deploy without AWS fails instead of passing", () => {
    const files = deployFiles({
      appName: "orders-app",
      defaultBranch: "main",
      packageManager: "npm",
      awsRegion: "eu-west-1",
    });
    const wf = parseYaml(files[WORKFLOW_FILE] ?? "") as {
      jobs: Record<
        string,
        {
          steps: {
            name?: string;
            if?: string;
            run?: string;
            "continue-on-error"?: boolean;
            with?: Record<string, unknown>;
          }[];
        }
      >;
    };
    const upload = wf.jobs.deploy?.steps.find((s) => s.name === "Upload deploy report");
    expect(upload?.["continue-on-error"]).toBe(true);
    expect(upload?.with?.["retention-days"]).toBe(1);
    // The check job stays green for pushes and pull requests, but a person-requested deploy or remove
    // with no AWS role fails: a green run that did nothing would also fool the expiry workflow.
    const guard = wf.jobs.check?.steps.find((s) => s.name?.startsWith("Fail a requested deploy"));
    expect(guard?.if).toContain("github.event_name == 'workflow_dispatch'");
    expect(guard?.if).toContain("action != 'oidc-probe'");
    expect(guard?.if).toContain(`vars.${AWS_ROLE_ARN} == ''`);
    expect(guard?.run).toContain("exit 1");
  });

  describe("installing dependencies", () => {
    const script = (packageManager: "bun" | "npm", job: "check" | "deploy") => {
      const files = deployFiles({
        appName: "orders-app",
        defaultBranch: "main",
        packageManager,
        awsRegion: "eu-west-1",
      });
      const wf = parseYaml(files[WORKFLOW_FILE] ?? "") as {
        jobs: Record<string, { steps: { name?: string; run?: string }[] }>;
      };
      return wf.jobs[job]?.steps.find((step) => step.name === "Install dependencies")?.run ?? "";
    };

    /** Runs the generated script in a scratch project with a fake package manager that logs where it ran. */
    const runIn = (text: string, manager: "bun" | "npm", layout: string[], failIn?: string) => {
      // The real path: on macOS the temp folder is a link, and `pwd` reports the resolved one.
      const dir = realpathSync(mkdtempSync(join(tmpdir(), "ezzo-install-")));
      try {
        for (const path of layout) {
          mkdirSync(join(dir, path.split("/").slice(0, -1).join("/") || "."), { recursive: true });
          writeFileSync(join(dir, path), path.endsWith("package.json") ? "{}" : "");
        }
        const bin = join(dir, "fake-bin");
        mkdirSync(bin);
        const log = join(dir, "install.log");
        writeFileSync(
          join(bin, manager),
          `#!/bin/sh\necho "$(pwd | sed "s|^${dir}||")|$*" >> "${log}"\n${
            failIn ? `case "$(pwd)" in *"${failIn}") exit 1;; esac\n` : ""
          }exit 0\n`,
        );
        chmodSync(join(bin, manager), 0o755);
        const result = spawnSync("bash", ["-e", "-c", text], {
          cwd: dir,
          env: { PATH: `${bin}:/usr/bin:/bin` },
          encoding: "utf8",
        });
        let lines: string[] = [];
        try {
          lines = readFileSync(log, "utf8").trim().split("\n");
        } catch {
          // nothing ran
        }
        return { code: result.status, lines };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    test("installs the root and every package that has its own package.json", () => {
      for (const manager of ["bun", "npm"] as const) {
        for (const job of ["check", "deploy"] as const) {
          const run = runIn(script(manager, job), manager, [
            "package.json",
            "packages/web/package.json",
            "packages/admin/package.json",
            "packages/functions/src/handler.ts", // handlers only: no package.json, nothing to install
          ]);
          expect(run.code).toBe(0);
          expect(run.lines).toEqual([
            `|install`,
            `/packages/admin|install`,
            `/packages/web|install`,
          ]);
        }
      }
    });

    test("a project with no packages folder installs just the root", () => {
      expect(runIn(script("bun", "deploy"), "bun", ["package.json"]).lines).toEqual(["|install"]);
    });

    test("a failing install of a site stops the workflow instead of letting the build fail later", () => {
      const run = runIn(
        script("bun", "deploy"),
        "bun",
        // A package after the failing one that installs fine: the failure must not be forgotten.
        ["package.json", "packages/web/package.json", "packages/zeta/package.json"],
        "/packages/web",
      );
      expect(run.code).not.toBe(0);
    });

    test("is plain shell with no expression in it, so no input can reach the shell", () => {
      expect(script("bun", "deploy")).not.toContain("${{");
      expect(script("npm", "check")).not.toContain("${{");
    });
  });
});

describe("a workflow that only runs when someone starts it (the default)", () => {
  const options = {
    appName: "orders-app",
    defaultBranch: "main",
    packageManager: "bun" as const,
    awsRegion: "eu-west-1",
  };
  const triggers = (files: Record<string, string>) =>
    Object.keys((parseYaml(files[WORKFLOW_FILE] ?? "") as { on: Record<string, unknown> }).on);

  test("has no push or pull_request trigger, so pushing the stack deploys nothing", () => {
    expect(triggers(deployFilesWith(options))).toEqual(["workflow_dispatch"]);
  });

  test("asking for the automatic one brings back both, so a team that wants CI deploys can have them", () => {
    expect(triggers(deployFilesWith({ ...options, automatic: true })).sort()).toEqual([
      "pull_request",
      "push",
      "workflow_dispatch",
    ]);
  });

  test("a push-deployed production stage is not reachable from the default workflow", () => {
    const text = deployFilesWith(options)[WORKFLOW_FILE] ?? "";
    expect(text).not.toMatch(/^\s+push:/m);
    expect(text).not.toMatch(/^\s+pull_request:/m);
  });

  test("the manual run still takes a stage and an action, and the expiry workflow is unchanged", () => {
    const files = deployFilesWith(options);
    expect(files[WORKFLOW_FILE]).toContain("workflow_dispatch:");
    expect(files[WORKFLOW_FILE]).toContain("Target stage name");
    expect(files[EXPIRY_WORKFLOW_FILE]).toContain("schedule:");
  });
});

describe("a workflow for a stack on Cloudflare", () => {
  const base = { appName: "links", defaultBranch: "main", packageManager: "bun" as const };
  const parsed = (providers: ("aws" | "cloudflare")[], extra: Partial<DeployOptions> = {}) => {
    const text = deployFilesWith({
      ...base,
      providers,
      ...(providers.includes("aws") ? { awsRegion: "eu-west-1" } : {}),
      ...extra,
    })[WORKFLOW_FILE]!;
    // biome-ignore lint/suspicious/noExplicitAny: a parsed workflow is only read in these tests
    return { text, doc: parseYaml(text) as any };
  };
  // biome-ignore lint/suspicious/noExplicitAny: a parsed workflow is only read in these tests
  const stepNamed = (doc: any, job: string, name: string) =>
    // biome-ignore lint/suspicious/noExplicitAny: a parsed workflow is only read in these tests
    doc.jobs[job].steps.find((s: any) => s.name === name);

  test("is a valid GitHub workflow, for Cloudflare alone and together with AWS", () => {
    const validate = new Ajv({ strict: false, allErrors: true }).compile(workflowSchema);
    for (const providers of [["cloudflare"], ["aws", "cloudflare"]] as const) {
      const { doc } = parsed([...providers]);
      expect(validate(doc)).toBe(true);
    }
  });

  test("needs nothing from AWS: no role, no AWS sign-in, no OIDC probe", () => {
    const { text, doc } = parsed(["cloudflare"]);
    expect(text).not.toContain(AWS_ROLE_ARN);
    expect(text).not.toContain("configure-aws-credentials");
    // The probe is not offered, and its AWS-only steps are not there.
    expect(
      stepNamed(doc, "check", "Inspect OIDC claims when AWS is not connected"),
    ).toBeUndefined();
    expect(doc.on.workflow_dispatch.inputs.action.options).toEqual(["deploy", "remove", "diff"]);
    // Only forks are held back (they get no secrets); there is no "AWS not connected" gate.
    expect(doc.jobs.deploy.if).toBe(
      "github.event_name != 'pull_request' || github.event.pull_request.head.repo.fork == false",
    );
  });

  test("runs in the production environment for the production stage and preview for any other", () => {
    const { doc } = parsed(["cloudflare"]);
    expect(doc.jobs.deploy.environment).toBe(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the GitHub Actions expression is the text being checked
      "${{ needs.check.outputs.stage == 'production' && 'production' || 'preview' }}",
    );
  });

  test("hands the token only to the step that checks it and the step that runs SST", () => {
    const { text, doc } = parsed(["cloudflare"]);
    const holders: string[] = [];
    for (const [jobName, job] of Object.entries(doc.jobs) as [
      string,
      { steps: { name: string; env?: Record<string, string> }[] },
    ][])
      for (const step of job.steps)
        if (Object.values(step.env ?? {}).some((v) => String(v).includes("secrets.CLOUDFLARE")))
          holders.push(`${jobName}: ${step.name}`);
    expect(holders).toEqual(["deploy: Check provider credentials", "deploy: Run SST action"]);
    // Never inside a script, where it could be echoed.
    for (const job of Object.values(doc.jobs) as { steps: { run?: string }[] }[])
      for (const step of job.steps) expect(step.run ?? "").not.toContain("secrets.");
    expect(text.length).toBeGreaterThan(0);
    // The Check job, which runs a pull request's own code, has no secrets at all.
    expect(JSON.stringify(doc.jobs.check)).not.toContain("secrets.");
  });

  test("the missing-secret check names the secrets and never prints them", () => {
    const { doc } = parsed(["cloudflare"]);
    const run = stepNamed(doc, "deploy", "Check provider credentials").run as string;
    expect(run).toContain("CLOUDFLARE_API_TOKEN");
    expect(run).toContain("CLOUDFLARE_DEFAULT_ACCOUNT_ID");
    expect(run).not.toContain('echo "$CLOUDFLARE');
    expect(run).not.toMatch(/printf[^\n]*\$CLOUDFLARE_API_TOKEN/);
  });

  test("with both clouds it keeps the AWS sign-in and gate, and adds the Cloudflare ones, without an environment", () => {
    const { text, doc } = parsed(["aws", "cloudflare"]);
    expect(text).toContain("configure-aws-credentials");
    expect(doc.jobs.deploy.if).toContain(`vars.${AWS_ROLE_ARN} != ''`);
    // A job in an environment presents an environment subject to AWS, and the role the designer makes trusts only the
    // default branch, so with AWS the deploy job is not in an environment (this used to be, and could not sign in).
    expect(doc.jobs.deploy.environment).toBeUndefined();
    expect(stepNamed(doc, "deploy", "Check provider credentials")).toBeDefined();
    expect(doc.on.workflow_dispatch.inputs.action.options).toContain("oidc-probe");
  });

  test("a stack on AWS alone is exactly as before: no Cloudflare step or environment", () => {
    const { text, doc } = parsed(["aws"]);
    expect(text).not.toContain("CLOUDFLARE");
    expect(doc.jobs.deploy.environment).toBeUndefined();
  });

  test("AWS needs a region, Cloudflare does not, and an empty list is refused", () => {
    expect(() => deployFilesWith({ ...base, providers: ["aws"] })).toThrow(/awsRegion/);
    expect(() => deployFilesWith({ ...base, providers: ["cloudflare"] })).not.toThrow();
    expect(() => deployFilesWith({ ...base, providers: [], awsRegion: "eu-west-1" })).toThrow(
      /providers/,
    );
  });

  test("the secrets are named once, for the designer's checklist", () => {
    expect([...CLOUDFLARE_SECRETS]).toEqual([
      "CLOUDFLARE_API_TOKEN",
      "CLOUDFLARE_DEFAULT_ACCOUNT_ID",
    ]);
    expect(CLOUDFLARE_ENVIRONMENTS.production).toBe("production");
  });
});

describe("a workflow for any provider that needs secrets", () => {
  const base = { appName: "site", defaultBranch: "main", packageManager: "bun" as const };
  const build = (options: Partial<DeployOptions>) => {
    const text = deployFilesWith({ ...base, ...options })[WORKFLOW_FILE]!;
    // biome-ignore lint/suspicious/noExplicitAny: a parsed workflow is only read in these tests
    return { text, doc: parseYaml(text) as any };
  };
  // biome-ignore lint/suspicious/noExplicitAny: a parsed workflow is only read in these tests
  const secretHolders = (doc: any): string[] => {
    const out: string[] = [];
    // biome-ignore lint/suspicious/noExplicitAny: a parsed workflow is only read in these tests
    for (const [jobName, job] of Object.entries(doc.jobs) as [string, any][])
      for (const step of job.steps)
        if (Object.values(step.env ?? {}).some((v) => String(v).includes("secrets.")))
          out.push(`${jobName}: ${step.name}`);
    return out;
  };

  test("Vercel's token is handed to the check and the SST step only, in a protected environment", () => {
    const { doc, text } = build({ providers: ["vercel"], credentials: ["VERCEL_API_TOKEN"] });
    expect(secretHolders(doc)).toEqual([
      "deploy: Check provider credentials",
      "deploy: Run SST action",
    ]);
    expect(doc.jobs.deploy.environment).toContain("'production'");
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the GitHub Actions expression is the text being checked
    expect(text).toContain("VERCEL_API_TOKEN: ${{ secrets.VERCEL_API_TOKEN }}");
    // A provider with no AWS, no Cloudflare: neither's machinery is there.
    expect(text).not.toContain("configure-aws-credentials");
    expect(text).not.toContain("CLOUDFLARE");
    const validate = new Ajv({ strict: false, allErrors: true }).compile(workflowSchema);
    expect(validate(doc)).toBe(true);
  });

  test("several providers share one list, without repeats, and AWS keeps its sign-in", () => {
    const { doc, text } = build({
      providers: ["aws", "cloudflare", "vercel"],
      awsRegion: "eu-west-1",
      credentials: ["CLOUDFLARE_API_TOKEN", "VERCEL_API_TOKEN", "CLOUDFLARE_API_TOKEN"],
    });
    expect(text).toContain("configure-aws-credentials");
    const env = Object.keys(
      // biome-ignore lint/suspicious/noExplicitAny: a parsed workflow is only read in these tests
      doc.jobs.deploy.steps.find((st: any) => st.name === "Run SST action").env,
    );
    expect(env.filter((k) => k === "CLOUDFLARE_API_TOKEN")).toHaveLength(1);
    expect(env).toContain("VERCEL_API_TOKEN");
  });

  test("a provider with no secrets (random, tls) adds nothing to the workflow", () => {
    const { doc, text } = build({ providers: ["random", "tls"] });
    expect(secretHolders(doc)).toEqual([]);
    expect(doc.jobs.deploy.environment).toBeUndefined();
    expect(text).not.toContain("Check provider credentials");
  });

  test("a stack that only names Cloudflare still gets Cloudflare's two secrets", () => {
    const { doc } = build({ providers: ["cloudflare"] });
    // biome-ignore lint/suspicious/noExplicitAny: a parsed workflow is only read in these tests
    const env = doc.jobs.deploy.steps.find((st: any) => st.name === "Run SST action").env;
    expect(Object.keys(env)).toEqual(expect.arrayContaining([...CLOUDFLARE_SECRETS]));
  });

  test("a name that is not an environment variable, or a provider name that is not a name, is refused", () => {
    for (const credentials of [["vercel_api_token"], ["VERCEL TOKEN"], ["X;rm -rf /"], ["1TOKEN"]])
      expect(() => deployFilesWith({ ...base, providers: ["vercel"], credentials })).toThrow(
        /credentials/,
      );
    for (const providers of [["Vercel"], ["a b"], ["x;y"], [""]])
      expect(() => deployFilesWith({ ...base, providers })).toThrow(/providers/);
  });

  test("the credential check, run for real, names what is missing and never prints a value", () => {
    const { doc } = build({
      providers: ["vercel"],
      credentials: ["VERCEL_API_TOKEN", "OTHER_SECRET"],
    });
    const steps = doc.jobs.deploy.steps as { name: string; run: string }[];
    const script = steps.find((st) => st.name === "Check provider credentials")?.run ?? "";
    expect(script).not.toBe("");
    const run = (env: Record<string, string>) =>
      spawnSync("sh", ["-c", script], { env: { PATH: "/usr/bin:/bin", ...env }, encoding: "utf8" });
    const ok = run({ VERCEL_API_TOKEN: "tok-123", OTHER_SECRET: "sec-456" });
    expect(ok.status).toBe(0);
    expect(ok.stdout + ok.stderr).not.toMatch(/tok-123|sec-456/);
    const partly = run({ VERCEL_API_TOKEN: "tok-123", OTHER_SECRET: "" });
    expect(partly.status).toBe(1);
    expect(partly.stdout).toContain("OTHER_SECRET");
    expect(partly.stdout).not.toContain("VERCEL_API_TOKEN");
    expect(partly.stdout + partly.stderr).not.toContain("tok-123");
    const none = run({});
    expect(none.status).toBe(1);
    expect(none.stdout).toMatch(/VERCEL_API_TOKEN.*OTHER_SECRET|OTHER_SECRET.*VERCEL_API_TOKEN/);
  });
});

describe("environments and the diff gate", () => {
  const base = { appName: "site", defaultBranch: "main", packageManager: "bun" as const };
  const build = (options: Partial<DeployOptions>) => {
    const text = deployFilesWith({ ...base, ...options })[WORKFLOW_FILE]!;
    // biome-ignore lint/suspicious/noExplicitAny: a parsed workflow is only read in these tests
    return { text, doc: parseYaml(text) as any };
  };
  const validate = new Ajv({ strict: false, allErrors: true }).compile(workflowSchema);
  const mixed = {
    providers: ["aws", "vercel"],
    credentials: ["VERCEL_API_TOKEN"],
    awsRegion: "eu-west-1",
  };

  test("with AWS the secrets are repository secrets and say so; without AWS they are environment secrets", () => {
    const withAws = build(mixed);
    expect(withAws.doc.jobs.deploy.environment).toBeUndefined();
    // The secret is still handed to the SST step, from the repository.
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the GitHub Actions expression is the text being checked
    expect(withAws.text).toContain("VERCEL_API_TOKEN: ${{ secrets.VERCEL_API_TOKEN }}");
    expect(withAws.text).toContain("Settings, Secrets and variables, Actions");
    const without = build({ providers: ["vercel"], credentials: ["VERCEL_API_TOKEN"] });
    expect(without.doc.jobs.deploy.environment).toContain("'production'");
    expect(without.text).toContain("Settings, Environments");
  });

  test("environments can be asked for explicitly, for a caller whose role trusts them", () => {
    expect(build({ ...mixed, environments: true }).doc.jobs.deploy.environment).toContain(
      "'production'",
    );
    expect(
      build({ providers: ["vercel"], credentials: ["VERCEL_API_TOKEN"], environments: false }).doc
        .jobs.deploy.environment,
    ).toBeUndefined();
  });

  test("there is no diff job unless it is asked for, and the deploy job is as it was", () => {
    const { doc } = build(mixed);
    expect(doc.jobs.diff).toBeUndefined();
    expect(doc.jobs.deploy.needs).toBe("check");
  });

  test("the diff job only reads: it runs sst diff before a deploy and can never deploy or remove", () => {
    const { doc, text } = build({ ...mixed, diffGate: true });
    const diff = doc.jobs.diff;
    expect(diff.needs).toBe("check");
    expect(diff.if).toContain("needs.check.outputs.action == 'deploy'");
    expect(diff.if).toContain(`vars.${AWS_ROLE_ARN} != ''`);
    const runs = diff.steps.map((st: { run?: string }) => st.run ?? "").join("\n");
    expect(runs).toContain("sst diff --stage");
    expect(runs).not.toMatch(/sst (deploy|remove)/);
    expect(validate(doc)).toBe(true);
    expect(text).toContain("configure-aws-credentials");
  });

  test("the deploy job waits for the diff, and still runs when there is no diff to wait for (a remove)", () => {
    const { doc } = build({ ...mixed, diffGate: true });
    expect(doc.jobs.deploy.needs).toEqual(["check", "diff"]);
    const condition = doc.jobs.deploy.if as string;
    expect(condition).toContain("!cancelled()");
    expect(condition).toContain("needs.check.result == 'success'");
    // A skipped diff (the action was not a deploy) does not hold the deploy job back; a failed one does.
    expect(condition).toContain("needs.diff.result == 'success' || needs.diff.result == 'skipped'");
    expect(condition).toContain(`vars.${AWS_ROLE_ARN} != ''`);
  });

  test("the diff job has the secrets of the deploy job and no more, in the same two steps", () => {
    const { doc } = build({
      providers: ["vercel"],
      credentials: ["VERCEL_API_TOKEN"],
      diffGate: true,
    });
    const holders: string[] = [];
    // biome-ignore lint/suspicious/noExplicitAny: a parsed workflow is only read in these tests
    for (const [jobName, job] of Object.entries(doc.jobs) as [string, any][])
      for (const step of job.steps)
        if (Object.values(step.env ?? {}).some((v) => String(v).includes("secrets.")))
          holders.push(`${jobName}: ${step.name}`);
    expect(holders).toEqual([
      "diff: Check provider credentials",
      "diff: Show what would change",
      "deploy: Check provider credentials",
      "deploy: Run SST action",
    ]);
    // Without AWS the diff runs in preview, which never waits for production's approval.
    expect(doc.jobs.diff.environment).toBe("preview");
  });

  test("with AWS the diff job is not in an environment either", () => {
    expect(build({ ...mixed, diffGate: true }).doc.jobs.diff.environment).toBeUndefined();
  });

  test("the diff step, run for real, puts the diff in the summary and fails the job when sst diff fails", () => {
    const { doc } = build({ providers: ["random"], diffGate: true });
    // biome-ignore lint/suspicious/noExplicitAny: a parsed workflow is only read in these tests
    const step = doc.jobs.diff.steps.find((st: any) => st.name === "Show what would change") as {
      run: string;
    };
    const dir = mkdtempSync(join(tmpdir(), "diff-"));
    try {
      mkdirSync(join(dir, "bin"));
      const stub = (code: number) =>
        writeFileSync(
          join(dir, "bin", "bunx"),
          `#!/bin/sh\necho "+ aws.s3.BucketV2 Files"\nexit ${code}\n`,
        );
      const run = (code: number) => {
        stub(code);
        chmodSync(join(dir, "bin", "bunx"), 0o755);
        const summary = join(dir, "summary.md");
        writeFileSync(summary, "");
        const result = spawnSync("sh", ["-c", step.run], {
          env: {
            PATH: `${join(dir, "bin")}:/usr/bin:/bin`,
            STAGE: "pr-7",
            RUNNER_TEMP: dir,
            GITHUB_STEP_SUMMARY: summary,
          },
          encoding: "utf8",
        });
        return {
          status: result.status,
          out: result.stdout,
          summary: readFileSync(summary, "utf8"),
        };
      };
      const ok = run(0);
      expect(ok.status).toBe(0);
      expect(ok.summary).toContain("What a deploy of pr-7 would change");
      expect(ok.summary).toContain("+ aws.s3.BucketV2 Files");
      expect(ok.out).toContain("+ aws.s3.BucketV2 Files");
      const bad = run(3);
      expect(bad.status).toBe(3);
      expect(bad.summary).toContain("+ aws.s3.BucketV2 Files");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

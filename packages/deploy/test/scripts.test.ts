import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import * as deployPkg from "../src";
import { deployFiles, OIDC_CLAIMS_SCRIPT_FILE, REPORT_SCRIPT_FILE, ReportPayload } from "../src";

function makeFakeJwt(
  claims: Record<string, unknown>,
  signatureLabel: string,
): {
  jwt: string;
  headerPart: string;
  payloadPart: string;
  signaturePart: string;
} {
  const headerPart = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "k1" })).toString(
    "base64url",
  );
  const payloadPart = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signaturePart = Buffer.from(signatureLabel).toString("base64url");
  return {
    jwt: `${headerPart}.${payloadPart}.${signaturePart}`,
    headerPart,
    payloadPart,
    signaturePart,
  };
}

function runNodeScript(
  scriptPath: string,
  cwd: string,
  env: Record<string, string | undefined>,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolveRun, rejectRun) => {
    const cleanEnv: Record<string, string> = {
      PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    };
    for (const [k, v] of Object.entries(env)) {
      if (v !== undefined) {
        cleanEnv[k] = v;
      }
    }

    const child = spawn("node", [scriptPath], {
      cwd,
      env: cleanEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", rejectRun);
    child.on("close", (code) => {
      resolveRun({ code, stdout, stderr });
    });
  });
}

describe("report.mjs end-to-end execution against local fake servers", () => {
  test("requests an OIDC token for the report URL origin and POSTs a valid ReportPayload with outputs and gzip+base64 state", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "ezzo-report-ok-"));
    const files = deployFiles({
      appName: "orders-app",
      defaultBranch: "main",
      packageManager: "bun",
      awsRegion: "eu-west-1",
    });

    const scriptPath = join(workDir, "report.mjs");
    writeFileSync(scriptPath, files[REPORT_SCRIPT_FILE] ?? "", "utf8");

    // Write .sst/outputs.json and a fake local node_modules/.bin/sst executable.
    mkdirSync(join(workDir, ".sst"), { recursive: true });
    writeFileSync(
      join(workDir, ".sst", "outputs.json"),
      JSON.stringify({
        ApiUrl: "https://api.orders.example.com",
        WebPort: 3000,
      }),
      "utf8",
    );

    const binDir = join(workDir, "node_modules", ".bin");
    mkdirSync(binDir, { recursive: true });
    const fakeSstPath = join(binDir, "sst");
    const fakeState = JSON.stringify({
      checkpoint: { latest: { resources: [{ type: "aws:s3/bucket:Bucket" }] } },
    });
    writeFileSync(
      fakeSstPath,
      `#!/bin/sh\nif [ "$1" = "state" ] && [ "$2" = "export" ] && [ "$3" = "--stage" ] && [ "$4" = "production" ]; then\n  printf '%s' '${fakeState}'\n  exit 0\nfi\nexit 1\n`,
      "utf8",
    );
    chmodSync(fakeSstPath, 0o755);

    const fakeRequestToken = "req_tok_alpha_9876543210_secret";
    const { jwt: fakeOidcToken, signaturePart } = makeFakeJwt(
      {
        iss: "https://token.actions.githubusercontent.com",
        sub: "repo:acme@101/orders-app@202:ref:refs/heads/main",
      },
      "sig_report_secret_9988776655",
    );

    let oidcRequestAuth = "";
    let oidcRequestAudience = "";
    let oidcRequestApiVersion = "";
    let reportAuthHeader = "";
    let receivedBody: unknown = null;

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/oidc") {
          oidcRequestAuth = req.headers.get("authorization") ?? "";
          oidcRequestAudience = url.searchParams.get("audience") ?? "";
          oidcRequestApiVersion = url.searchParams.get("api-version") ?? "";
          return Response.json({ value: fakeOidcToken });
        }
        if (url.pathname === "/v1/deploy-report") {
          reportAuthHeader = req.headers.get("authorization") ?? "";
          receivedBody = await req.json();
          return Response.json({ ok: true });
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    try {
      const origin = `http://127.0.0.1:${server.port}`;
      const runResult = await runNodeScript(scriptPath, workDir, {
        PLATFORM_REPORT_URL: `${origin}/v1/deploy-report`,
        ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/oidc?api-version=2.0`,
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: fakeRequestToken,
        GITHUB_REPOSITORY: "acme/orders-app",
        GITHUB_RUN_ID: "987654",
        GITHUB_RUN_ATTEMPT: "2",
        GITHUB_SHA: "0123456789abcdef0123456789abcdef01234567",
        GITHUB_REF: "refs/heads/main",
        DEPLOY_STAGE: "production",
        DEPLOY_ACTION: "deploy",
        DEPLOY_RESULT: "success",
        DEPLOY_STARTED_AT: "2026-11-17T00:00:00Z",
      });

      expect(runResult.code).toBe(0);
      expect(runResult.stdout).not.toContain(fakeRequestToken);
      expect(runResult.stdout).not.toContain(fakeOidcToken);
      expect(runResult.stdout).not.toContain(signaturePart);
      expect(runResult.stderr).not.toContain(fakeRequestToken);
      expect(runResult.stderr).not.toContain(fakeOidcToken);

      expect(oidcRequestAuth).toBe(`Bearer ${fakeRequestToken}`);
      expect(oidcRequestAudience).toBe(origin);
      expect(oidcRequestApiVersion).toBe("2.0");
      expect(reportAuthHeader).toBe(`Bearer ${fakeOidcToken}`);

      const parsed = ReportPayload.parse(receivedBody);
      expect(parsed).toEqual({
        version: 1,
        repo: { owner: "acme", name: "orders-app" },
        runId: 987654,
        runAttempt: 2,
        sha: "0123456789abcdef0123456789abcdef01234567",
        ref: "refs/heads/main",
        stage: "production",
        action: "deploy",
        result: "success",
        outputs: {
          ApiUrl: "https://api.orders.example.com",
          WebPort: "3000",
        },
        stateExportGzipBase64: parsed.stateExportGzipBase64,
        stateExportBytes: Buffer.byteLength(fakeState, "utf8"),
        startedAt: "2026-11-17T00:00:00Z",
        finishedAt: parsed.finishedAt,
      });

      const decompressed = gunzipSync(
        new Uint8Array(Buffer.from(parsed.stateExportGzipBase64 ?? "", "base64")),
      ).toString("utf8");
      expect(JSON.parse(decompressed)).toEqual(JSON.parse(fakeState));
    } finally {
      server.stop(true);
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test("fails closed and sends nothing to the server when DEPLOY_STAGE is missing, when GITHUB_REPOSITORY is missing, or when GITHUB_RUN_ID is malformed", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "ezzo-report-fail-closed-"));
    const files = deployFiles({
      appName: "orders-app",
      defaultBranch: "main",
      packageManager: "bun",
      awsRegion: "eu-west-1",
    });
    const scriptPath = join(workDir, "report.mjs");
    writeFileSync(scriptPath, files[REPORT_SCRIPT_FILE] ?? "", "utf8");

    let serverHits = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        serverHits += 1;
        return Response.json({ ok: true });
      },
    });

    try {
      const origin = `http://127.0.0.1:${server.port}`;
      const validBaseEnv: Record<string, string | undefined> = {
        PLATFORM_REPORT_URL: `${origin}/v1/deploy-report`,
        ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/oidc`,
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: "req_tok_fail_closed",
        GITHUB_REPOSITORY: "acme/orders-app",
        GITHUB_RUN_ID: "42",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_SHA: "0123456789abcdef0123456789abcdef01234567",
        GITHUB_REF: "refs/heads/main",
        DEPLOY_STAGE: "production",
        DEPLOY_ACTION: "deploy",
        DEPLOY_RESULT: "success",
      };

      const invalidCases: Array<{
        label: string;
        overrides: Record<string, string | undefined>;
        expectedVarName: string;
      }> = [
        {
          label: "missing DEPLOY_STAGE",
          overrides: { DEPLOY_STAGE: undefined },
          expectedVarName: "DEPLOY_STAGE",
        },
        {
          label: "malformed DEPLOY_STAGE",
          overrides: { DEPLOY_STAGE: "Invalid Stage!" },
          expectedVarName: "DEPLOY_STAGE",
        },
        {
          label: "missing GITHUB_REPOSITORY",
          overrides: { GITHUB_REPOSITORY: undefined },
          expectedVarName: "GITHUB_REPOSITORY",
        },
        {
          label: "malformed GITHUB_REPOSITORY without slash",
          overrides: { GITHUB_REPOSITORY: "acme-only" },
          expectedVarName: "GITHUB_REPOSITORY",
        },
        {
          label: "malformed GITHUB_RUN_ID",
          overrides: { GITHUB_RUN_ID: "not-a-number" },
          expectedVarName: "GITHUB_RUN_ID",
        },
        {
          label: "missing DEPLOY_ACTION",
          overrides: { DEPLOY_ACTION: undefined },
          expectedVarName: "DEPLOY_ACTION",
        },
        {
          label: "missing GITHUB_SHA",
          overrides: { GITHUB_SHA: undefined },
          expectedVarName: "GITHUB_SHA",
        },
        {
          label: "missing GITHUB_REF",
          overrides: { GITHUB_REF: undefined },
          expectedVarName: "GITHUB_REF",
        },
      ];

      for (const c of invalidCases) {
        serverHits = 0;
        const result = await runNodeScript(scriptPath, workDir, {
          ...validBaseEnv,
          ...c.overrides,
        });
        expect(result.code).toBe(0);
        expect(serverHits).toBe(0);
        expect(result.stderr).toContain("::warning");
        expect(result.stderr).toContain(c.expectedVarName);
      }
    } finally {
      server.stop(true);
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test("rejects malformed GITHUB_SHA shapes (too short, uppercase, non-hex, 41 characters), warns naming GITHUB_SHA without echoing the value, sends nothing, and exits 0", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "ezzo-report-bad-sha-"));
    const files = deployFiles({
      appName: "orders-app",
      defaultBranch: "main",
      packageManager: "bun",
      awsRegion: "eu-west-1",
    });
    const scriptPath = join(workDir, "report.mjs");
    writeFileSync(scriptPath, files[REPORT_SCRIPT_FILE] ?? "", "utf8");

    let serverHits = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        serverHits += 1;
        return Response.json({ ok: true });
      },
    });

    try {
      const origin = `http://127.0.0.1:${server.port}`;
      const baseEnv: Record<string, string | undefined> = {
        PLATFORM_REPORT_URL: `${origin}/v1/deploy-report`,
        ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/oidc`,
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: "req_tok_sha_probe",
        GITHUB_REPOSITORY: "acme/orders-app",
        GITHUB_RUN_ID: "42",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_REF: "refs/heads/main",
        DEPLOY_STAGE: "production",
        DEPLOY_ACTION: "deploy",
        DEPLOY_RESULT: "success",
      };

      const malformedShas = [
        "not-a-sha",
        "0123456789abcdef",
        "0123456789ABCDEF0123456789ABCDEF01234567",
        "0123456789abcdef0123456789abcdef0123456g",
        "0123456789abcdef0123456789abcdef012345678",
      ];

      for (const badSha of malformedShas) {
        serverHits = 0;
        const result = await runNodeScript(scriptPath, workDir, {
          ...baseEnv,
          GITHUB_SHA: badSha,
        });
        expect(result.code).toBe(0);
        expect(serverHits).toBe(0);
        expect(result.stderr).toContain("::warning");
        expect(result.stderr).toContain("GITHUB_SHA");
        expect(result.stderr).not.toContain(badSha);
      }
    } finally {
      server.stop(true);
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test("rejects malformed GITHUB_REPOSITORY values (no slash, extra slash, empty owner, ..), warns naming GITHUB_REPOSITORY without echoing the value, sends nothing, and exits 0", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "ezzo-report-bad-repo-"));
    const files = deployFiles({
      appName: "orders-app",
      defaultBranch: "main",
      packageManager: "bun",
      awsRegion: "eu-west-1",
    });
    const scriptPath = join(workDir, "report.mjs");
    writeFileSync(scriptPath, files[REPORT_SCRIPT_FILE] ?? "", "utf8");

    let serverHits = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        serverHits += 1;
        return Response.json({ ok: true });
      },
    });

    try {
      const origin = `http://127.0.0.1:${server.port}`;
      const baseEnv: Record<string, string | undefined> = {
        PLATFORM_REPORT_URL: `${origin}/v1/deploy-report`,
        ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/oidc`,
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: "req_tok_repo_probe",
        GITHUB_RUN_ID: "42",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_SHA: "0123456789abcdef0123456789abcdef01234567",
        GITHUB_REF: "refs/heads/main",
        DEPLOY_STAGE: "production",
        DEPLOY_ACTION: "deploy",
        DEPLOY_RESULT: "success",
      };

      const malformedRepos = [
        "noslashrepo",
        "acme/orders/extra",
        "/orders-app",
        "acme/",
        "../orders-app",
        "acme/..",
        "./orders-app",
        "acme/.",
        "acme/orders$bad",
      ];

      for (const badRepo of malformedRepos) {
        serverHits = 0;
        const result = await runNodeScript(scriptPath, workDir, {
          ...baseEnv,
          GITHUB_REPOSITORY: badRepo,
        });
        expect(result.code).toBe(0);
        expect(serverHits).toBe(0);
        expect(result.stderr).toContain("::warning");
        expect(result.stderr).toContain("GITHUB_REPOSITORY");
        expect(result.stderr).not.toContain(badRepo);
      }
    } finally {
      server.stop(true);
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test("rejects malformed GITHUB_REF values (missing refs/ prefix, whitespace, or control characters), warns naming GITHUB_REF, sends nothing, and exits 0", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "ezzo-report-bad-ref-"));
    const files = deployFiles({
      appName: "orders-app",
      defaultBranch: "main",
      packageManager: "bun",
      awsRegion: "eu-west-1",
    });
    const scriptPath = join(workDir, "report.mjs");
    writeFileSync(scriptPath, files[REPORT_SCRIPT_FILE] ?? "", "utf8");

    let serverHits = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        serverHits += 1;
        return Response.json({ ok: true });
      },
    });

    try {
      const origin = `http://127.0.0.1:${server.port}`;
      const baseEnv: Record<string, string | undefined> = {
        PLATFORM_REPORT_URL: `${origin}/v1/deploy-report`,
        ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/oidc`,
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: "req_tok_ref_probe",
        GITHUB_REPOSITORY: "acme/orders-app",
        GITHUB_RUN_ID: "42",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_SHA: "0123456789abcdef0123456789abcdef01234567",
        DEPLOY_STAGE: "production",
        DEPLOY_ACTION: "deploy",
        DEPLOY_RESULT: "success",
      };

      const malformedRefs = [
        "heads/main",
        "main",
        "refs/",
        "refs/heads/main branch",
        "refs/heads/main\tbranch",
        "refs/heads/main\x07bell",
        "refs/heads/main\x7fdel",
      ];

      for (const badRef of malformedRefs) {
        serverHits = 0;
        const result = await runNodeScript(scriptPath, workDir, {
          ...baseEnv,
          GITHUB_REF: badRef,
        });
        expect(result.code).toBe(0);
        expect(serverHits).toBe(0);
        expect(result.stderr).toContain("::warning");
        expect(result.stderr).toContain("GITHUB_REF");
      }
    } finally {
      server.stop(true);
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test('rejects GITHUB_RUN_ID "012" and other non-decimal positive integer forms, warns naming GITHUB_RUN_ID, sends nothing, and exits 0', async () => {
    const workDir = mkdtempSync(join(tmpdir(), "ezzo-report-bad-runid-"));
    const files = deployFiles({
      appName: "orders-app",
      defaultBranch: "main",
      packageManager: "bun",
      awsRegion: "eu-west-1",
    });
    const scriptPath = join(workDir, "report.mjs");
    writeFileSync(scriptPath, files[REPORT_SCRIPT_FILE] ?? "", "utf8");

    let serverHits = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        serverHits += 1;
        return Response.json({ ok: true });
      },
    });

    try {
      const origin = `http://127.0.0.1:${server.port}`;
      const baseEnv: Record<string, string | undefined> = {
        PLATFORM_REPORT_URL: `${origin}/v1/deploy-report`,
        ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/oidc`,
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: "req_tok_runid_probe",
        GITHUB_REPOSITORY: "acme/orders-app",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_SHA: "0123456789abcdef0123456789abcdef01234567",
        GITHUB_REF: "refs/heads/main",
        DEPLOY_STAGE: "production",
        DEPLOY_ACTION: "deploy",
        DEPLOY_RESULT: "success",
      };

      for (const badRunId of ["012", "1e3", "-1", "", " 5", "0"]) {
        serverHits = 0;
        const result = await runNodeScript(scriptPath, workDir, {
          ...baseEnv,
          GITHUB_RUN_ID: badRunId,
        });
        expect(result.code).toBe(0);
        expect(serverHits).toBe(0);
        expect(result.stderr).toContain("::warning");
        expect(result.stderr).toContain("GITHUB_RUN_ID");
        if (badRunId.trim().length > 1) {
          expect(result.stderr).not.toContain(badRunId);
        }
      }
    } finally {
      server.stop(true);
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test('rejects GITHUB_RUN_ATTEMPT "0" and other non-decimal positive integer forms, warns naming GITHUB_RUN_ATTEMPT, sends nothing, and exits 0', async () => {
    const workDir = mkdtempSync(join(tmpdir(), "ezzo-report-bad-attempt-"));
    const files = deployFiles({
      appName: "orders-app",
      defaultBranch: "main",
      packageManager: "bun",
      awsRegion: "eu-west-1",
    });
    const scriptPath = join(workDir, "report.mjs");
    writeFileSync(scriptPath, files[REPORT_SCRIPT_FILE] ?? "", "utf8");

    let serverHits = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        serverHits += 1;
        return Response.json({ ok: true });
      },
    });

    try {
      const origin = `http://127.0.0.1:${server.port}`;
      const baseEnv: Record<string, string | undefined> = {
        PLATFORM_REPORT_URL: `${origin}/v1/deploy-report`,
        ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/oidc`,
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: "req_tok_attempt_probe",
        GITHUB_REPOSITORY: "acme/orders-app",
        GITHUB_RUN_ID: "42",
        GITHUB_SHA: "0123456789abcdef0123456789abcdef01234567",
        GITHUB_REF: "refs/heads/main",
        DEPLOY_STAGE: "production",
        DEPLOY_ACTION: "deploy",
        DEPLOY_RESULT: "success",
      };

      // Missing (undefined) GITHUB_RUN_ATTEMPT must also fail closed rather than defaulting to "1".
      for (const badAttempt of [undefined, "0", "012", "1e3", "-1", "", " 5"]) {
        serverHits = 0;
        const result = await runNodeScript(scriptPath, workDir, {
          ...baseEnv,
          GITHUB_RUN_ATTEMPT: badAttempt,
        });
        expect(result.code).toBe(0);
        expect(serverHits).toBe(0);
        expect(result.stderr).toContain("::warning");
        expect(result.stderr).toContain("GITHUB_RUN_ATTEMPT");
        if (badAttempt !== undefined && badAttempt.trim().length > 1) {
          expect(result.stderr).not.toContain(badAttempt);
        }
      }
    } finally {
      server.stop(true);
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test("omits startedAt with a warning naming DEPLOY_STARTED_AT when DEPLOY_STARTED_AT is garbage while still sending the report", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "ezzo-report-bad-startedat-"));
    const files = deployFiles({
      appName: "orders-app",
      defaultBranch: "main",
      packageManager: "bun",
      awsRegion: "eu-west-1",
    });
    const scriptPath = join(workDir, "report.mjs");
    writeFileSync(scriptPath, files[REPORT_SCRIPT_FILE] ?? "", "utf8");

    const { jwt: fakeOidcToken } = makeFakeJwt(
      { sub: "repo:acme/orders-app" },
      "sig_started_at_probe",
    );
    let receivedBody: unknown = null;

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/oidc") {
          return Response.json({ value: fakeOidcToken });
        }
        receivedBody = await req.json();
        return Response.json({ ok: true });
      },
    });

    try {
      const origin = `http://127.0.0.1:${server.port}`;
      const garbageStartedAt = "not-an-iso-timestamp-at-all";
      const result = await runNodeScript(scriptPath, workDir, {
        PLATFORM_REPORT_URL: `${origin}/v1/deploy-report`,
        ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/oidc`,
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: "req_tok_started_at",
        GITHUB_REPOSITORY: "acme/orders-app",
        GITHUB_RUN_ID: "42",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_SHA: "0123456789abcdef0123456789abcdef01234567",
        GITHUB_REF: "refs/heads/main",
        DEPLOY_STAGE: "production",
        DEPLOY_ACTION: "oidc-probe",
        DEPLOY_RESULT: "success",
        DEPLOY_STARTED_AT: garbageStartedAt,
      });

      expect(result.code).toBe(0);
      expect(result.stderr).toContain("::warning");
      expect(result.stderr).toContain("DEPLOY_STARTED_AT");
      expect(result.stderr).not.toContain(garbageStartedAt);

      const parsed = ReportPayload.parse(receivedBody);
      expect(parsed.startedAt).toBeUndefined();
      expect(parsed.finishedAt).toBeDefined();
    } finally {
      server.stop(true);
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test("agrees between report.mjs and ReportPayload across a shared table of accepted and rejected field values and interpolates regex constants from src/payload.ts", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "ezzo-report-parity-"));
    const files = deployFiles({
      appName: "orders-app",
      defaultBranch: "main",
      packageManager: "bun",
      awsRegion: "eu-west-1",
    });
    const scriptSource = files[REPORT_SCRIPT_FILE] ?? "";
    const scriptPath = join(workDir, "report.mjs");
    writeFileSync(scriptPath, scriptSource, "utf8");

    const { jwt: fakeOidcToken } = makeFakeJwt(
      { sub: "repo:acme/orders-app" },
      "sig_parity_table_1234",
    );
    let receivedBody: unknown = null;
    let reportHits = 0;

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/oidc") {
          return Response.json({ value: fakeOidcToken });
        }
        reportHits += 1;
        receivedBody = await req.json();
        return Response.json({ ok: true });
      },
    });

    try {
      const origin = `http://127.0.0.1:${server.port}`;

      const validBase = {
        repository: "acme/orders-app",
        owner: "acme",
        name: "orders-app",
        runId: "98765",
        runAttempt: "1",
        sha: "0123456789abcdef0123456789abcdef01234567",
        ref: "refs/heads/main",
        stage: "production",
        action: "oidc-probe",
        result: "success",
        startedAt: "2026-11-16T23:05:09Z",
      };

      const sharedCases: Array<{
        label: string;
        accept: boolean;
        envOverrides: Partial<typeof validBase>;
        schemaPayloadOverrides?: Record<string, unknown>;
        omitsStartedAt?: boolean;
      }> = [
        {
          label: "valid 40-char SHA-1 and standard repo/ref/timestamps",
          accept: true,
          envOverrides: {},
        },
        {
          label: "valid 64-char SHA-256 and dotted/underscored repo owner/name",
          accept: true,
          envOverrides: {
            repository: "acme.org_1/orders-app.v2",
            owner: "acme.org_1",
            name: "orders-app.v2",
            sha: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
            ref: "refs/pull/42/merge",
            runId: "1",
            runAttempt: "3",
            startedAt: "2026-11-16T23:05:09.123Z",
          },
        },
        {
          label: "SHA too short (16 chars)",
          accept: false,
          envOverrides: { sha: "0123456789abcdef" },
        },
        {
          label: "SHA with uppercase hex characters",
          accept: false,
          envOverrides: { sha: "0123456789ABCDEF0123456789abcdef01234567" },
        },
        {
          label: "SHA with non-hex characters",
          accept: false,
          envOverrides: { sha: "not-a-sha" },
        },
        {
          label: "SHA with 41 hex characters",
          accept: false,
          envOverrides: { sha: "0123456789abcdef0123456789abcdef012345678" },
        },
        {
          label: "repository owner is '..'",
          accept: false,
          envOverrides: { repository: "../orders-app", owner: "..", name: "orders-app" },
        },
        {
          label: "repository name is '.'",
          accept: false,
          envOverrides: { repository: "acme/.", owner: "acme", name: "." },
        },
        {
          label: "repository with extra slash in name",
          accept: false,
          envOverrides: {
            repository: "acme/orders/sub",
            owner: "acme",
            name: "orders/sub",
          },
        },
        {
          label: "ref not starting with refs/",
          accept: false,
          envOverrides: { ref: "heads/main" },
        },
        {
          label: "ref with embedded whitespace",
          accept: false,
          envOverrides: { ref: "refs/heads/my branch" },
        },
        {
          label: "ref with control character",
          accept: false,
          envOverrides: { ref: "refs/heads/main\x07" },
        },
        {
          label: "runId with leading zero ('012')",
          accept: false,
          envOverrides: { runId: "012" },
        },
        {
          label: "runId in scientific notation ('1e3')",
          accept: false,
          envOverrides: { runId: "1e3" },
        },
        {
          label: "runId negative ('-1')",
          accept: false,
          envOverrides: { runId: "-1" },
        },
        {
          label: "runAttempt zero ('0')",
          accept: false,
          envOverrides: { runAttempt: "0" },
        },
        {
          label: "runAttempt with leading space (' 5')",
          accept: false,
          envOverrides: { runAttempt: " 5" },
        },
        {
          label: "startedAt non-UTC offset rejected by schema and omitted by script",
          accept: false,
          omitsStartedAt: true,
          envOverrides: { startedAt: "2026-11-16T23:05:09+01:00" },
        },
        {
          label:
            "startedAt impossible calendar date (Feb 30) rejected by schema and omitted by script",
          accept: false,
          omitsStartedAt: true,
          envOverrides: { startedAt: "2026-02-30T12:00:00Z" },
        },
      ];

      for (const c of sharedCases) {
        const merged = { ...validBase, ...c.envOverrides };
        reportHits = 0;
        receivedBody = null;

        const scriptRun = await runNodeScript(scriptPath, workDir, {
          PLATFORM_REPORT_URL: `${origin}/v1/deploy-report`,
          ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/oidc`,
          ACTIONS_ID_TOKEN_REQUEST_TOKEN: "req_tok_parity",
          GITHUB_REPOSITORY: merged.repository,
          GITHUB_RUN_ID: merged.runId,
          GITHUB_RUN_ATTEMPT: merged.runAttempt,
          GITHUB_SHA: merged.sha,
          GITHUB_REF: merged.ref,
          DEPLOY_STAGE: merged.stage,
          DEPLOY_ACTION: merged.action,
          DEPLOY_RESULT: merged.result,
          DEPLOY_STARTED_AT: merged.startedAt,
        });

        const candidatePayload = {
          version: 1,
          repo: { owner: merged.owner, name: merged.name },
          runId: merged.runId,
          runAttempt: merged.runAttempt,
          sha: merged.sha,
          ref: merged.ref,
          stage: merged.stage,
          action: merged.action,
          result: merged.result,
          outputs: {},
          startedAt: merged.startedAt,
          finishedAt: "2026-11-16T23:06:00Z",
          ...c.schemaPayloadOverrides,
        };
        const schemaCheck = ReportPayload.safeParse(candidatePayload);

        if (c.accept) {
          expect(schemaCheck.success).toBe(true);
          expect(scriptRun.code).toBe(0);
          expect(reportHits).toBe(1);
          const posted = ReportPayload.parse(receivedBody);
          expect(posted.sha).toBe(merged.sha);
          expect(posted.ref).toBe(merged.ref);
          expect(posted.repo).toEqual({ owner: merged.owner, name: merged.name });
          expect(posted.startedAt).toBe(merged.startedAt);
        } else if (c.omitsStartedAt) {
          // Schema rejects the malformed startedAt when present, and script omits it so the report still validates.
          expect(schemaCheck.success).toBe(false);
          expect(scriptRun.code).toBe(0);
          expect(reportHits).toBe(1);
          expect(scriptRun.stderr).toContain("DEPLOY_STARTED_AT");
          const posted = ReportPayload.parse(receivedBody);
          expect(posted.startedAt).toBeUndefined();
        } else {
          expect(schemaCheck.success).toBe(false);
          expect(scriptRun.code).toBe(0);
          expect(reportHits).toBe(0);
        }
      }

      // Verify that report.mjs embeds the exact regex sources exported by src/payload.ts and src/stage.ts.
      expect(scriptSource).toContain(JSON.stringify(deployPkg.STAGE_PATTERN?.source));
      expect(scriptSource).toContain(
        JSON.stringify(deployPkg.POSITIVE_DECIMAL_INT_PATTERN?.source),
      );
      expect(scriptSource).toContain(JSON.stringify(deployPkg.GIT_SHA_PATTERN?.source));
      expect(scriptSource).toContain(JSON.stringify(deployPkg.GITHUB_REPOSITORY_PATTERN?.source));
      expect(scriptSource).toContain(JSON.stringify(deployPkg.REPO_PART_PATTERN?.source));
      expect(scriptSource).toContain(JSON.stringify(deployPkg.GIT_REF_PATTERN?.source));
      expect(scriptSource).toContain(JSON.stringify(deployPkg.UTC_ISO_TIMESTAMP_PATTERN?.source));
    } finally {
      server.stop(true);
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test("round-trips a large sst state export via gzip+base64 and handles too_large, timeout, failed, and not_applicable states", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "ezzo-report-states-"));
    const files = deployFiles({
      appName: "orders-app",
      defaultBranch: "main",
      packageManager: "bun",
      awsRegion: "eu-west-1",
    });
    const scriptPath = join(workDir, "report.mjs");
    writeFileSync(scriptPath, files[REPORT_SCRIPT_FILE] ?? "", "utf8");

    const binDir = join(workDir, "node_modules", ".bin");
    mkdirSync(binDir, { recursive: true });
    const fakeSstPath = join(binDir, "sst");

    const { jwt: fakeOidcToken } = makeFakeJwt({ sub: "repo:acme/orders-app" }, "sig_state_123456");
    let receivedBody: unknown = null;

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/oidc") {
          return Response.json({ value: fakeOidcToken });
        }
        receivedBody = await req.json();
        return Response.json({ ok: true });
      },
    });

    try {
      const origin = `http://127.0.0.1:${server.port}`;
      const baseEnv: Record<string, string | undefined> = {
        PLATFORM_REPORT_URL: `${origin}/report`,
        ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/oidc`,
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: "req_token_state",
        GITHUB_REPOSITORY: "acme/orders-app",
        GITHUB_RUN_ID: "10",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_SHA: "abcdef0123456789abcdef0123456789abcdef01",
        GITHUB_REF: "refs/heads/main",
        DEPLOY_STAGE: "pr-7",
        DEPLOY_ACTION: "deploy",
        DEPLOY_RESULT: "success",
      };

      // (1) Large JSON state (> 400 KiB uncompressed) compresses below 256 KiB and round-trips intact.
      const largeStateObj = {
        version: 3,
        deployment: {
          resources: Array.from({ length: 2500 }, (_, i) => ({
            urn: `urn:pulumi:pr-7::orders-app::aws:lambda/function:Function::Handler${i}`,
            custom: true,
            id: `orders-app-pr-7-handler-${i}`,
            type: "aws:lambda/function:Function",
            outputs: {
              arn: `arn:aws:lambda:eu-west-1:123456789012:function:orders-app-pr-7-handler-${i}`,
              memorySize: 512,
              runtime: "nodejs22.x",
              description: " Unicode check: € £ ¥ 🚀 ",
            },
          })),
        },
      };
      const largeStateJson = JSON.stringify(largeStateObj);
      const largeStateFile = join(workDir, "large-state.json");
      writeFileSync(largeStateFile, largeStateJson, "utf8");
      expect(Buffer.byteLength(largeStateJson, "utf8")).toBeGreaterThan(400_000);

      writeFileSync(fakeSstPath, `#!/bin/sh\ncat "${largeStateFile}"\n`, "utf8");
      chmodSync(fakeSstPath, 0o755);

      receivedBody = null;
      const largeRun = await runNodeScript(scriptPath, workDir, baseEnv);
      expect(largeRun.code).toBe(0);
      const largeParsed = ReportPayload.parse(receivedBody);
      expect(largeParsed.stateExportSkipped).toBeUndefined();
      expect(largeParsed.stateExportBytes).toBe(Buffer.byteLength(largeStateJson, "utf8"));
      expect(largeParsed.stateExportGzipBase64).toBeDefined();
      const roundTripped = JSON.parse(
        gunzipSync(
          new Uint8Array(Buffer.from(largeParsed.stateExportGzipBase64 ?? "", "base64")),
        ).toString("utf8"),
      );
      expect(roundTripped).toEqual(largeStateObj);

      // (2) Export whose compressed form exceeds the cap is skipped with `too_large` and no state is sent.
      const incompressibleJson = JSON.stringify({
        blob: randomBytes(2048).toString("base64"),
      });
      const incompressibleFile = join(workDir, "incompressible-state.json");
      writeFileSync(incompressibleFile, incompressibleJson, "utf8");
      writeFileSync(fakeSstPath, `#!/bin/sh\ncat "${incompressibleFile}"\n`, "utf8");
      chmodSync(fakeSstPath, 0o755);

      receivedBody = null;
      const tooLargeRun = await runNodeScript(scriptPath, workDir, {
        ...baseEnv,
        REPORT_MAX_STATE_GZIP_BYTES: "256",
      });
      expect(tooLargeRun.code).toBe(0);
      expect(tooLargeRun.stderr).toContain("::warning");
      const tooLargeParsed = ReportPayload.parse(receivedBody);
      expect(tooLargeParsed.stateExportGzipBase64).toBeUndefined();
      expect(tooLargeParsed.stateExportSkipped).toBe("too_large");
      expect(tooLargeParsed.stateExportBytes).toBe(Buffer.byteLength(incompressibleJson, "utf8"));

      // (3) Hung export is killed after REPORT_STATE_TIMEOUT_MS and skipped with `timeout`.
      writeFileSync(fakeSstPath, "#!/bin/sh\nsleep 10\n", "utf8");
      chmodSync(fakeSstPath, 0o755);

      receivedBody = null;
      const timeoutRun = await runNodeScript(scriptPath, workDir, {
        ...baseEnv,
        REPORT_STATE_TIMEOUT_MS: "150",
      });
      expect(timeoutRun.code).toBe(0);
      const timeoutParsed = ReportPayload.parse(receivedBody);
      expect(timeoutParsed.stateExportGzipBase64).toBeUndefined();
      expect(timeoutParsed.stateExportSkipped).toBe("timeout");

      // (4) Failing export (non-zero exit code) is skipped with `failed`, and missing DEPLOY_RESULT becomes `failure`.
      writeFileSync(fakeSstPath, "#!/bin/sh\nexit 2\n", "utf8");
      chmodSync(fakeSstPath, 0o755);

      receivedBody = null;
      const failedRun = await runNodeScript(scriptPath, workDir, {
        ...baseEnv,
        DEPLOY_RESULT: undefined,
      });
      expect(failedRun.code).toBe(0);
      const failedParsed = ReportPayload.parse(receivedBody);
      expect(failedParsed.stateExportGzipBase64).toBeUndefined();
      expect(failedParsed.stateExportSkipped).toBe("failed");
      expect(failedParsed.result).toBe("failure");

      // (5) `diff` and `oidc-probe` actions skip state export with `not_applicable`.
      for (const nonStateAction of ["diff", "oidc-probe"] as const) {
        receivedBody = null;
        const naRun = await runNodeScript(scriptPath, workDir, {
          ...baseEnv,
          DEPLOY_ACTION: nonStateAction,
        });
        expect(naRun.code).toBe(0);
        const naParsed = ReportPayload.parse(receivedBody);
        expect(naParsed.stateExportGzipBase64).toBeUndefined();
        expect(naParsed.stateExportSkipped).toBe("not_applicable");
      }
    } finally {
      server.stop(true);
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test("retries transient HTTP failures with backoff and never fails the job or leaks tokens when all retries fail", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "ezzo-report-retry-"));
    const files = deployFiles({
      appName: "orders-app",
      defaultBranch: "main",
      packageManager: "bun",
      awsRegion: "eu-west-1",
    });
    const scriptPath = join(workDir, "report.mjs");
    writeFileSync(scriptPath, files[REPORT_SCRIPT_FILE] ?? "", "utf8");

    const fakeRequestToken = "req_tok_retry_secret_11223344";
    const { jwt: fakeOidcToken, signaturePart } = makeFakeJwt(
      { sub: "repo:acme/orders-app" },
      "sig_retry_secret_55667788",
    );

    let postAttempts = 0;
    let shouldAlwaysFail = false;

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/oidc") {
          return Response.json({ value: fakeOidcToken });
        }
        postAttempts += 1;
        if (shouldAlwaysFail || postAttempts < 3) {
          return new Response(`Transient error with ${fakeOidcToken} and ${fakeRequestToken}`, {
            status: 503,
          });
        }
        return Response.json({ ok: true });
      },
    });

    try {
      const origin = `http://127.0.0.1:${server.port}`;
      const baseEnv = {
        PLATFORM_REPORT_URL: `${origin}/report`,
        ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/oidc`,
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: fakeRequestToken,
        GITHUB_REPOSITORY: "acme/orders-app",
        GITHUB_RUN_ID: "11",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_SHA: "abcdef0123456789abcdef0123456789abcdef01",
        GITHUB_REF: "refs/heads/main",
        DEPLOY_STAGE: "production",
        DEPLOY_ACTION: "deploy",
        DEPLOY_RESULT: "failure",
        REPORT_INITIAL_BACKOFF_MS: "20",
        REPORT_MAX_DURATION_MS: "2000",
      };

      // Case 1: succeeds on the 3rd attempt after two 503 responses.
      const recovered = await runNodeScript(scriptPath, workDir, baseEnv);
      expect(recovered.code).toBe(0);
      expect(postAttempts).toBe(3);

      // Case 2: all attempts fail; script prints a warning, exits 0, and never prints tokens.
      postAttempts = 0;
      shouldAlwaysFail = true;
      const exhausted = await runNodeScript(scriptPath, workDir, baseEnv);
      expect(exhausted.code).toBe(0);
      expect(postAttempts).toBeGreaterThanOrEqual(2);
      expect(exhausted.stderr).toContain("::warning");
      expect(exhausted.stdout).not.toContain(fakeRequestToken);
      expect(exhausted.stdout).not.toContain(fakeOidcToken);
      expect(exhausted.stdout).not.toContain(signaturePart);
      expect(exhausted.stderr).not.toContain(fakeRequestToken);
      expect(exhausted.stderr).not.toContain(fakeOidcToken);
      expect(exhausted.stderr).not.toContain(signaturePart);
    } finally {
      server.stop(true);
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});

describe("report.mjs writes the report to a file", () => {
  const env = (extra: Record<string, string | undefined> = {}) => ({
    GITHUB_REPOSITORY: "acme/orders-app",
    GITHUB_RUN_ID: "321",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_SHA: "0123456789abcdef0123456789abcdef01234567",
    GITHUB_REF: "refs/heads/main",
    DEPLOY_STAGE: "preview-karim",
    DEPLOY_ACTION: "deploy",
    DEPLOY_RESULT: "success",
    ...extra,
  });
  const setup = () => {
    const workDir = mkdtempSync(join(tmpdir(), "ezzo-report-file-"));
    const files = deployFiles({
      appName: "orders-app",
      defaultBranch: "main",
      packageManager: "bun",
      awsRegion: "eu-west-1",
    });
    const scriptPath = join(workDir, "report.mjs");
    writeFileSync(scriptPath, files[REPORT_SCRIPT_FILE] ?? "", "utf8");
    mkdirSync(join(workDir, ".sst"), { recursive: true });
    writeFileSync(
      join(workDir, ".sst", "outputs.json"),
      JSON.stringify({ ApiUrl: "https://a.example" }),
    );
    return { workDir, scriptPath, reportPath: join(workDir, "ezzo-report.json") };
  };

  test("with no platform address at all, the report is still written and is a valid ReportPayload", async () => {
    const { workDir, scriptPath, reportPath } = setup();
    try {
      const run = await runNodeScript(scriptPath, workDir, env());
      expect(run.code).toBe(0);
      const parsed = ReportPayload.parse(JSON.parse(readFileSync(reportPath, "utf8")));
      expect(parsed.stage).toBe("preview-karim");
      expect(parsed.runId).toBe(321);
      expect(parsed.result).toBe("success");
      expect(parsed.outputs).toEqual({ ApiUrl: "https://a.example" });
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test("a push that fails does not lose the report", async () => {
    const { workDir, scriptPath, reportPath } = setup();
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response("nope", { status: 500 }),
    });
    try {
      const origin = `http://127.0.0.1:${server.port}`;
      const run = await runNodeScript(
        scriptPath,
        workDir,
        env({
          PLATFORM_REPORT_URL: `${origin}/report`,
          ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/oidc`,
          ACTIONS_ID_TOKEN_REQUEST_TOKEN: "req-token",
          REPORT_MAX_DURATION_MS: "300",
          REPORT_INITIAL_BACKOFF_MS: "50",
        }),
      );
      expect(run.code).toBe(0);
      // The token request failed, so nothing was pushed, but the file is still there.
      expect(existsSync(reportPath)).toBe(true);
      expect(ReportPayload.safeParse(JSON.parse(readFileSync(reportPath, "utf8"))).success).toBe(
        true,
      );
    } finally {
      server.stop(true);
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test("a failed run is recorded as a failure, never as a success", async () => {
    const { workDir, scriptPath, reportPath } = setup();
    try {
      await runNodeScript(scriptPath, workDir, env({ DEPLOY_RESULT: "" }));
      expect(JSON.parse(readFileSync(reportPath, "utf8")).result).toBe("failure");
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});

describe("oidc-claims.mjs execution against a local fake OIDC endpoint", () => {
  test("prints only the decoded payload claims for audience sts.amazonaws.com and never prints the token or signature", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "ezzo-oidc-claims-"));
    const files = deployFiles({
      appName: "orders-app",
      defaultBranch: "main",
      packageManager: "bun",
      awsRegion: "eu-west-1",
    });
    const scriptPath = join(workDir, "oidc-claims.mjs");
    writeFileSync(scriptPath, files[OIDC_CLAIMS_SCRIPT_FILE] ?? "", "utf8");

    const fakeRequestToken = "req_tok_claims_secret_77889900";
    const expectedClaims = {
      iss: "https://token.actions.githubusercontent.com",
      aud: "sts.amazonaws.com",
      sub: "repo:acme@12345/orders-app@67890:ref:refs/heads/main",
      repository: "acme/orders-app",
      repository_id: "67890",
      repository_owner_id: "12345",
    };
    const { jwt, headerPart, payloadPart, signaturePart } = makeFakeJwt(
      expectedClaims,
      "super_secret_jwt_signature_bytes_do_not_print",
    );

    let requestedAudience = "";
    let requestedAuth = "";

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        requestedAudience = url.searchParams.get("audience") ?? "";
        requestedAuth = req.headers.get("authorization") ?? "";
        return Response.json({ value: jwt });
      },
    });

    try {
      const origin = `http://127.0.0.1:${server.port}`;
      const result = await runNodeScript(scriptPath, workDir, {
        ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/token?api-version=2.0`,
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: fakeRequestToken,
      });

      expect(result.code).toBe(0);
      expect(requestedAudience).toBe("sts.amazonaws.com");
      expect(requestedAuth).toBe(`Bearer ${fakeRequestToken}`);

      const decoded = JSON.parse(result.stdout);
      expect(decoded).toEqual(expectedClaims);

      // Must never print the raw JWT, base64url parts, signature, or request token.
      expect(result.stdout).not.toContain(jwt);
      expect(result.stdout).not.toContain(headerPart);
      expect(result.stdout).not.toContain(payloadPart);
      expect(result.stdout).not.toContain(signaturePart);
      expect(result.stdout).not.toContain(fakeRequestToken);
      expect(result.stderr).not.toContain(signaturePart);
      expect(result.stderr).not.toContain(fakeRequestToken);
    } finally {
      server.stop(true);
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test("redacts tokens from error output when the OIDC token response is malformed", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "ezzo-oidc-claims-err-"));
    const files = deployFiles({
      appName: "orders-app",
      defaultBranch: "main",
      packageManager: "bun",
      awsRegion: "eu-west-1",
    });
    const scriptPath = join(workDir, "oidc-claims.mjs");
    writeFileSync(scriptPath, files[OIDC_CLAIMS_SCRIPT_FILE] ?? "", "utf8");

    const fakeRequestToken = "req_tok_malformed_secret_445566";
    const malformedToken = "not_a_valid_jwt_secret_segment_112233";

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return Response.json({ value: malformedToken });
      },
    });

    try {
      const origin = `http://127.0.0.1:${server.port}`;
      const result = await runNodeScript(scriptPath, workDir, {
        ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/token`,
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: fakeRequestToken,
      });

      expect(result.code).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("OIDC token is not a three-part JWT.");
      expect(result.stderr).not.toContain(fakeRequestToken);
      expect(result.stderr).not.toContain(malformedToken);
    } finally {
      server.stop(true);
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});

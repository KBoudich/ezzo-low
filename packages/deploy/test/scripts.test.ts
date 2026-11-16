import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  env: Record<string, string>,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn("node", [scriptPath], {
      cwd,
      env: {
        PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
        ...env,
      },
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
  test("requests an OIDC token for the report URL origin and POSTs a valid ReportPayload with outputs and state", async () => {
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
        stateExport: fakeState,
        truncated: false,
        startedAt: "2026-11-17T00:00:00Z",
        finishedAt: parsed.finishedAt,
      });
    } finally {
      server.stop(true);
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test("truncates sst state export cleanly on UTF-8 codepoint boundaries and marks truncated true", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "ezzo-report-trunc-"));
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
    // Repeat a 3-byte UTF-8 character ("€") 50 times = 150 UTF-8 bytes; cap at 64 bytes.
    const multiByteState = "€".repeat(50);
    writeFileSync(fakeSstPath, `#!/bin/sh\nprintf '%s' '${multiByteState}'\n`, "utf8");
    chmodSync(fakeSstPath, 0o755);

    const { jwt: fakeOidcToken } = makeFakeJwt({ sub: "repo:acme/orders-app" }, "sig_trunc_123456");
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
      const runResult = await runNodeScript(scriptPath, workDir, {
        PLATFORM_REPORT_URL: `${origin}/report`,
        ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/oidc`,
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: "req_token_trunc",
        GITHUB_REPOSITORY: "acme/orders-app",
        GITHUB_RUN_ID: "10",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_SHA: "abcdef",
        GITHUB_REF: "refs/heads/main",
        DEPLOY_STAGE: "pr-7",
        DEPLOY_ACTION: "deploy",
        DEPLOY_RESULT: "success",
        REPORT_MAX_STATE_BYTES: "64",
      });

      expect(runResult.code).toBe(0);
      const parsed = ReportPayload.parse(receivedBody);
      expect(parsed.truncated).toBe(true);
      expect(parsed.stateExport).toBeDefined();
      const exportedBytes = Buffer.byteLength(parsed.stateExport ?? "", "utf8");
      // 21 "€" characters = 63 bytes (<= 64), and must not contain a split replacement character.
      expect(exportedBytes).toBe(63);
      expect(parsed.stateExport).not.toContain("\uFFFD");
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
        GITHUB_SHA: "abcdef",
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

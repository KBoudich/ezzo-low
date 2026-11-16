import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import {
  createAppJwt,
  createGitHubClient,
  createInstallationTokenProvider,
  GitHubError,
} from "../src";
import { startFakeGitHub } from "./fake-github";

function key(format: "pkcs1" | "pkcs8"): string {
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return pair.privateKey.export({ type: format, format: "pem" }) as string;
}

function decodePart(part: string): Record<string, unknown> {
  return JSON.parse(atob(part.replaceAll("-", "+").replaceAll("_", "/"))) as Record<
    string,
    unknown
  >;
}

describe("GitHub App authentication", () => {
  test("creates a correctly timed JWT from PKCS1 and PKCS8 keys", async () => {
    for (const format of ["pkcs1", "pkcs8"] as const) {
      const jwt = await createAppJwt({
        appId: 123,
        privateKeyPem: key(format),
        now: 1_800_000_000_000,
      });
      const [header, claims, signature] = jwt.split(".");
      expect(decodePart(header ?? "")).toEqual({ alg: "RS256", typ: "JWT" });
      expect(decodePart(claims ?? "")).toEqual({
        iat: 1_799_999_940,
        exp: 1_800_000_600,
        iss: "123",
      });
      expect(signature).toBeTruthy();
    }
  });

  test("shares concurrent token refreshes and reuses an unexpired token", async () => {
    let calls = 0;
    let now = 1_800_000_000_000;
    const provider = createInstallationTokenProvider({
      appId: 1,
      privateKeyPem: key("pkcs8"),
      installationId: 2,
      now: () => now,
      fetch: async () => {
        calls += 1;
        return Response.json({
          token: "installation-secret",
          expires_at: "2027-01-15T08:30:00.000Z",
        });
      },
    });
    expect(
      await Promise.all([provider.getToken(), provider.getToken(), provider.getToken()]),
    ).toEqual(["installation-secret", "installation-secret", "installation-secret"]);
    expect(calls).toBe(1);
    await provider.getToken();
    expect(calls).toBe(1);
    now += 26 * 60 * 1000;
    await provider.getToken();
    expect(calls).toBe(2);
  });
});

describe("repository operations", () => {
  test("creates and reads repositories and deletes a repository", async () => {
    const fake = startFakeGitHub();
    try {
      const client = createGitHubClient({
        token: "test-token",
        baseUrl: fake.url,
        userAgent: "ezzo-test",
      });
      const expected = { owner: "alice", repo: "demo", id: 90, ownerId: 42 };
      expect(await client.createRepoForAuthenticatedUser("demo")).toEqual(expected);
      expect(await client.createRepoInOrg("acme", "demo")).toEqual(expected);
      expect(await client.getRepo({ owner: "alice", repo: "demo" })).toEqual(expected);
      await client.deleteRepo({ owner: "alice", repo: "demo" });
      expect(fake.calls[0]?.accept).toBe("application/vnd.github+json");
      expect(fake.calls[0]?.apiVersion).toBe("2022-11-28");
      expect(fake.calls[0]?.userAgent).toBe("ezzo-test");
      expect((fake.calls[0]?.body as { auto_init?: boolean } | undefined)?.auto_init).toBe(true);
      expect((fake.calls[1]?.body as { auto_init?: boolean } | undefined)?.auto_init).toBe(true);
    } finally {
      fake.close();
    }
  });

  test("commits UTF8 files, skips empty commits, and deletes paths", async () => {
    const fake = startFakeGitHub();
    try {
      const client = createGitHubClient({
        token: "test-token",
        baseUrl: fake.url,
        userAgent: "ezzo-test",
      });
      const input = {
        owner: "alice",
        repo: "demo",
        branch: "main",
        message: "first",
        files: { "src/message.txt": "été — 東京" },
      };
      const first = await client.commitFiles(input);
      const countCommits = () =>
        fake.calls.filter((call) => call.path.endsWith("/git/commits") && call.method === "POST")
          .length;
      expect(first).toContain("commit-");
      expect(countCommits()).toBe(1);
      const unchanged = await client.commitFiles(input);
      expect(unchanged).toBe(first);
      expect(countCommits()).toBe(1);
      await client.commitFiles({ ...input, files: { "src/message.txt": null } });
      expect(countCommits()).toBe(2);
      expect(fake.files.has("src/message.txt")).toBe(false);
    } finally {
      fake.close();
    }
  });

  test("identifies the missing Workflows permission and omits the supplied token from errors", async () => {
    const fake = startFakeGitHub({ missingWorkflows: true });
    try {
      const client = createGitHubClient({
        token: "test-token",
        baseUrl: fake.url,
        userAgent: "ezzo-test",
      });
      await expect(
        client.commitFiles({
          owner: "alice",
          repo: "demo",
          branch: "main",
          message: "workflow",
          files: { ".github/workflows/deploy.yml": "name: deploy" },
        }),
      ).rejects.toThrow("Workflows permission");
      const badTokenClient = createGitHubClient({
        token: "test-token-secret",
        baseUrl: fake.url,
        userAgent: "ezzo-test",
      });
      try {
        await badTokenClient.getRepo({ owner: "alice", repo: "demo" });
      } catch (error) {
        expect((error as Error).message).not.toContain("test-token-secret");
      }
    } finally {
      fake.close();
    }
  });
});

describe("Actions and error handling", () => {
  test("dispatches a workflow and reads runs and job steps", async () => {
    const fake = startFakeGitHub();
    try {
      const client = createGitHubClient({
        token: "test-token",
        baseUrl: fake.url,
        userAgent: "ezzo-test",
      });
      await client.dispatchWorkflow({
        owner: "alice",
        repo: "demo",
        workflow: "deploy.yml",
        ref: "main",
        inputs: { stage: "production" },
      });
      expect(fake.calls.some((call) => call.path.endsWith("/dispatches"))).toBe(true);
      expect(
        (
          await client.listWorkflowRuns({
            owner: "alice",
            repo: "demo",
            event: "workflow_dispatch",
          })
        ).length,
      ).toBe(1);
      expect((await client.getWorkflowRun({ owner: "alice", repo: "demo", runId: 7 })).id).toBe(7);
      expect(
        (await client.listRunJobs({ owner: "alice", repo: "demo", runId: 7 }))[0]?.steps?.[0]?.name,
      ).toBe("Deploy");
      expect((await client.listRunJobs({ owner: "alice", repo: "demo", runId: 7 })).length).toBe(2);
      const run = await client.findDispatchedRun({
        owner: "alice",
        repo: "demo",
        createdAfter: "2000-01-01T00:00:00.000Z",
        timeoutMs: 0,
        now: () => 1,
      });
      expect(run?.event).toBe("workflow_dispatch");
      const noRun = await client.findDispatchedRun({
        owner: "alice",
        repo: "demo",
        createdAfter: "2999-01-01T00:00:00.000Z",
        timeoutMs: 0,
        now: () => 1,
      });
      expect(noRun).toBeNull();
      await client.setActionsVariable({
        owner: "alice",
        repo: "demo",
        name: "AWS_ROLE_ARN",
        value: "arn:example",
      });
      await client.setActionsVariable({
        owner: "alice",
        repo: "demo",
        name: "AWS_ROLE_ARN",
        value: "arn:updated",
      });
      await client.cancelRun({ owner: "alice", repo: "demo", runId: 7 });
      await client.rerunFailedJobs({ owner: "alice", repo: "demo", runId: 7 });
    } finally {
      fake.close();
    }
  });

  test("does not forward authorization to another host when downloading job logs", async () => {
    let receivedAuthorization: string | null = null;
    const logs = Bun.serve({
      port: 0,
      fetch(request) {
        receivedAuthorization = request.headers.get("Authorization");
        return new Response("log archive");
      },
    });
    const fake = startFakeGitHub({ logUrl: `http://127.0.0.1:${logs.port}/archive` });
    try {
      const client = createGitHubClient({
        token: "test-token",
        baseUrl: fake.url,
        userAgent: "ezzo-test",
      });
      expect(await client.getJobLogs({ owner: "alice", repo: "demo", runId: 7 })).toBe(
        "log archive",
      );
      expect(receivedAuthorization).toBeNull();
    } finally {
      fake.close();
      logs.stop();
    }
  });

  test("maps API status and rate limit metadata without retaining token text", async () => {
    const fake = startFakeGitHub();
    try {
      const client = createGitHubClient({
        token: "bad-secret",
        baseUrl: fake.url,
        userAgent: "ezzo-test",
      });
      try {
        await client.getRepo({ owner: "alice", repo: "demo" });
      } catch (error) {
        expect(error).toBeInstanceOf(GitHubError);
        const githubError = error as GitHubError;
        expect(githubError.status).toBe(401);
        expect(githubError.requestId).toBe("FAKE-1");
        expect(githubError.rateLimitRemaining).toBe("4999");
        expect(githubError.rateLimitReset).toBe("1900000000");
        expect(githubError.retryAfter).toBe("60");
        expect(githubError.message).not.toContain("bad-secret");
      }
    } finally {
      fake.close();
    }
  });
});

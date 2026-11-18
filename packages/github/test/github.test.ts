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

function client(url: string, token = "test-token") {
  return createGitHubClient({ token, baseUrl: url, userAgent: "ezzo-test" });
}

const repoInput = { owner: "alice", repo: "demo" };
const repoIdentity = { owner: "alice", repo: "demo", id: 90, ownerId: 42 };

describe("GitHub App authentication", () => {
  test("sets the expected RS256 JWT claims with clock-skew margin", async () => {
    const jwt = await createAppJwt({
      appId: 123,
      privateKeyPem: key("pkcs8"),
      now: 1_800_000_000_000,
    });
    const [header, claims, signature] = jwt.split(".");
    expect(decodePart(header ?? "")).toEqual({ alg: "RS256", typ: "JWT" });
    expect(decodePart(claims ?? "")).toEqual({
      iat: 1_799_999_940,
      exp: 1_800_000_540,
      iss: "123",
    });
    expect(signature).toBeTruthy();
  });

  test("accepts a GitHub PKCS#1 private key", async () => {
    expect((await createAppJwt({ appId: 1, privateKeyPem: key("pkcs1") })).split(".")).toHaveLength(
      3,
    );
  });

  test("accepts a PKCS#8 private key", async () => {
    expect((await createAppJwt({ appId: 1, privateKeyPem: key("pkcs8") })).split(".")).toHaveLength(
      3,
    );
  });

  test("rejects a malformed key without echoing the supplied key", async () => {
    const secretKey = "MALFORMED-PRIVATE-KEY-SECRET";
    let errorMessage = "";
    try {
      await createAppJwt({
        appId: 1,
        privateKeyPem: `-----BEGIN PRIVATE KEY-----\n${secretKey}\n-----END PRIVATE KEY-----`,
      });
    } catch (error) {
      errorMessage = (error as Error).message;
    }
    expect(errorMessage).toBeTruthy();
    expect(errorMessage).not.toContain(secretKey);
  });

  test("caches an unexpired installation token", async () => {
    let requests = 0;
    const now = 1_800_000_000_000;
    const provider = createInstallationTokenProvider({
      appId: 1,
      privateKeyPem: key("pkcs8"),
      installationId: 2,
      now: () => now,
      fetch: async () => {
        requests += 1;
        return Response.json({
          token: "cached",
          expires_at: new Date(now + 60 * 60_000).toISOString(),
        });
      },
    });
    expect(await provider.getToken()).toBe("cached");
    expect(await provider.getToken()).toBe("cached");
    expect(requests).toBe(1);
  });

  test("refreshes an installation token when under five minutes remain", async () => {
    let requests = 0;
    let now = 1_800_000_000_000;
    const provider = createInstallationTokenProvider({
      appId: 1,
      privateKeyPem: key("pkcs8"),
      installationId: 2,
      now: () => now,
      fetch: async () => {
        requests += 1;
        return Response.json({
          token: `token-${requests}`,
          expires_at: new Date(now + 7 * 60_000).toISOString(),
        });
      },
    });
    expect(await provider.getToken()).toBe("token-1");
    now += 3 * 60_000;
    expect(await provider.getToken()).toBe("token-2");
    expect(requests).toBe(2);
  });

  test("shares one installation-token request between concurrent callers", async () => {
    let requests = 0;
    const now = 1_800_000_000_000;
    const provider = createInstallationTokenProvider({
      appId: 1,
      privateKeyPem: key("pkcs8"),
      installationId: 2,
      now: () => now,
      fetch: async () => {
        requests += 1;
        return Response.json({
          token: "shared",
          expires_at: new Date(now + 60 * 60_000).toISOString(),
        });
      },
    });
    expect(
      await Promise.all([provider.getToken(), provider.getToken(), provider.getToken()]),
    ).toEqual(["shared", "shared", "shared"]);
    expect(requests).toBe(1);
  });

  test("uses the configured API base URL for installation tokens", async () => {
    let requestedUrl = "";
    let requestedUserAgent = "";
    const now = 1_800_000_000_000;
    const provider = createInstallationTokenProvider({
      appId: 1,
      privateKeyPem: key("pkcs8"),
      installationId: 22,
      baseUrl: "https://example.test/api",
      now: () => now,
      fetch: async (input, init) => {
        requestedUrl = String(input);
        requestedUserAgent = new Headers(init?.headers).get("User-Agent") ?? "";
        return Response.json({
          token: "base-url",
          expires_at: new Date(now + 60 * 60_000).toISOString(),
        });
      },
    });
    expect(await provider.getToken()).toBe("base-url");
    expect(requestedUrl).toBe("https://example.test/api/app/installations/22/access_tokens");
    expect(requestedUserAgent).toBe("ezzo-low");
  });
});

describe("repository operations", () => {
  test("creates a repository with an initial commit so the Git Data API can write to it", async () => {
    const fake = startFakeGitHub();
    try {
      expect(await client(fake.url).createRepoForAuthenticatedUser("demo")).toEqual(repoIdentity);
      expect(fake.calls[0]?.body).toMatchObject({ auto_init: true });
    } finally {
      fake.close();
    }
  });

  test("creates an organization repository with an initial commit", async () => {
    const fake = startFakeGitHub();
    try {
      expect(await client(fake.url).createRepoInOrg("acme", "demo")).toEqual(repoIdentity);
      expect(fake.calls[0]?.path).toBe("/orgs/acme/repos");
    } finally {
      fake.close();
    }
  });

  test("reads repository names and numeric identifiers", async () => {
    const fake = startFakeGitHub();
    try {
      expect(await client(fake.url).getRepo(repoInput)).toEqual(repoIdentity);
    } finally {
      fake.close();
    }
  });

  test("deletes a repository", async () => {
    const fake = startFakeGitHub();
    try {
      await client(fake.url).deleteRepo(repoInput);
      expect(fake.calls[0]?.method).toBe("DELETE");
    } finally {
      fake.close();
    }
  });

  test("sends the required GitHub headers", async () => {
    const fake = startFakeGitHub();
    try {
      await client(fake.url).getRepo(repoInput);
      expect(fake.calls[0]).toMatchObject({
        authorization: "Bearer test-token",
        accept: "application/vnd.github+json",
        apiVersion: "2022-11-28",
        userAgent: "ezzo-test",
      });
    } finally {
      fake.close();
    }
  });

  test("commits project files and skips unchanged files without creating an empty commit", async () => {
    const fake = startFakeGitHub();
    try {
      const api = client(fake.url);
      const input = {
        ...repoInput,
        branch: "main",
        message: "write",
        files: { "src/a.txt": "first" },
      };
      const firstSha = await api.commitFiles(input);
      const unchangedSha = await api.commitFiles(input);
      const commits = fake.calls.filter(
        (call) => call.path.endsWith("/git/commits") && call.method === "POST",
      );
      expect(unchangedSha).toBe(firstSha);
      expect(commits).toHaveLength(1);
    } finally {
      fake.close();
    }
  });

  test("deletes a path from a commit tree", async () => {
    const fake = startFakeGitHub();
    try {
      const api = client(fake.url);
      await api.commitFiles({
        ...repoInput,
        branch: "main",
        message: "add",
        files: { "src/remove.txt": "remove me" },
      });
      await api.commitFiles({
        ...repoInput,
        branch: "main",
        message: "delete",
        files: { "src/remove.txt": null },
      });
      expect(fake.files.has("src/remove.txt")).toBe(false);
    } finally {
      fake.close();
    }
  });

  test("preserves non-ASCII content when writing a blob", async () => {
    const fake = startFakeGitHub();
    try {
      await client(fake.url).commitFiles({
        ...repoInput,
        branch: "main",
        message: "unicode",
        files: { "src/message.txt": "été — 東京" },
      });
      expect(fake.files.get("src/message.txt")).toBe("été — 東京");
    } finally {
      fake.close();
    }
  });

  test("keeps slash separators in branch references", async () => {
    const fake = startFakeGitHub();
    try {
      await client(fake.url).commitFiles({
        ...repoInput,
        branch: "designer/orders",
        message: "branch",
        files: { "order.txt": "ok" },
      });
      expect(fake.calls.some((call) => call.path.includes("/git/ref/heads/designer/orders"))).toBe(
        true,
      );
      expect(fake.calls.some((call) => call.path.toLowerCase().includes("%2f"))).toBe(false);
    } finally {
      fake.close();
    }
  });

  test("explains that workflow files need the Workflows permission", async () => {
    const fake = startFakeGitHub({ missingWorkflows: true });
    try {
      const promise = client(fake.url).commitFiles({
        ...repoInput,
        branch: "main",
        message: "workflow",
        files: { ".github/workflows/deploy.yml": "name: deploy" },
      });
      await expect(promise).rejects.toThrow("Workflows permission");
    } finally {
      fake.close();
    }
  });

  test("refuses to commit when GitHub marks the recursive tree truncated", async () => {
    const fake = startFakeGitHub({ truncatedTree: true });
    try {
      const promise = client(fake.url).commitFiles({
        ...repoInput,
        branch: "main",
        message: "safe",
        files: { a: "b" },
      });
      await expect(promise).rejects.toThrow("truncated recursive tree");
    } finally {
      fake.close();
    }
  });

  test("creates an Actions variable", async () => {
    const fake = startFakeGitHub();
    try {
      await client(fake.url).setActionsVariable({
        ...repoInput,
        name: "AWS_ROLE_ARN",
        value: "arn:first",
      });
      expect(fake.calls[0]?.method).toBe("POST");
    } finally {
      fake.close();
    }
  });

  test("updates an existing Actions variable after create returns conflict", async () => {
    const fake = startFakeGitHub();
    try {
      const api = client(fake.url);
      await api.setActionsVariable({ ...repoInput, name: "AWS_ROLE_ARN", value: "arn:first" });
      await api.setActionsVariable({ ...repoInput, name: "AWS_ROLE_ARN", value: "arn:updated" });
      expect(fake.calls.slice(-2).map((call) => call.method)).toEqual(["POST", "PATCH"]);
    } finally {
      fake.close();
    }
  });
});

describe("Actions workflow operations", () => {
  test("dispatches a workflow and returns after the 204 response", async () => {
    const fake = startFakeGitHub();
    try {
      await client(fake.url).dispatchWorkflow({
        ...repoInput,
        workflow: "deploy.yml",
        ref: "main",
        inputs: { stage: "production" },
      });
      expect(fake.calls[0]?.path).toContain("/actions/workflows/deploy.yml/dispatches");
    } finally {
      fake.close();
    }
  });

  test("lists workflow runs", async () => {
    const fake = startFakeGitHub();
    try {
      expect((await client(fake.url).listWorkflowRuns(repoInput)).map((run) => run.id)).toEqual([
        7,
      ]);
    } finally {
      fake.close();
    }
  });

  test("follows a relative same-origin pagination link", async () => {
    const relativeLink = '</repos/alice/demo/actions/runs/7/jobs?page=2>; rel="next"';
    const fake = startFakeGitHub({ nextLink: relativeLink });
    try {
      expect(
        (await client(fake.url).listRunJobs({ ...repoInput, runId: 7 })).map((job) => job.id),
      ).toEqual([5, 6]);
    } finally {
      fake.close();
    }
  });

  test("stops after the requested pagination page cap", async () => {
    const fake = startFakeGitHub();
    try {
      expect(
        (await client(fake.url).listRunJobs({ ...repoInput, runId: 7, maxPages: 1 })).length,
      ).toBe(1);
      expect(fake.calls).toHaveLength(1);
    } finally {
      fake.close();
    }
  });

  test("refuses a pagination link to another origin before sending a request there", async () => {
    let hostileRequests = 0;
    const hostile = Bun.serve({
      port: 0,
      fetch() {
        hostileRequests += 1;
        return Response.json({});
      },
    });
    const fake = startFakeGitHub({
      nextLink: `<http://127.0.0.1:${hostile.port}/steal>; rel="next"`,
    });
    try {
      let caught: unknown;
      try {
        await client(fake.url).listWorkflowRuns(repoInput);
      } catch (error) {
        caught = error;
      }
      expect(hostileRequests).toBe(0);
      expect(caught).toBeInstanceOf(GitHubError);
      expect((caught as GitHubError).message).toContain("Pagination link was refused");
      expect(fake.calls).toHaveLength(1);
    } finally {
      fake.close();
      hostile.stop();
    }
  });

  test("gets a workflow run by ID", async () => {
    const fake = startFakeGitHub();
    try {
      expect((await client(fake.url).getWorkflowRun({ ...repoInput, runId: 7 })).id).toBe(7);
    } finally {
      fake.close();
    }
  });

  test("lists jobs with their individual steps", async () => {
    const fake = startFakeGitHub();
    try {
      expect(
        (await client(fake.url).listRunJobs({ ...repoInput, runId: 7 }))[0]?.steps?.[0]?.name,
      ).toBe("Deploy");
    } finally {
      fake.close();
    }
  });

  test("cancels a workflow run", async () => {
    const fake = startFakeGitHub();
    try {
      await client(fake.url).cancelRun({ ...repoInput, runId: 7 });
      expect(fake.calls[0]?.method).toBe("POST");
    } finally {
      fake.close();
    }
  });

  test("reruns only failed jobs", async () => {
    const fake = startFakeGitHub();
    try {
      await client(fake.url).rerunFailedJobs({ ...repoInput, runId: 7 });
      expect(fake.calls[0]?.path.endsWith("/rerun-failed-jobs")).toBe(true);
    } finally {
      fake.close();
    }
  });

  test("downloads one job's plain-text log", async () => {
    const logs = Bun.serve({
      port: 0,
      fetch() {
        return new Response("job log text");
      },
    });
    const fake = startFakeGitHub({ logUrl: `http://127.0.0.1:${logs.port}/text` });
    try {
      expect(await client(fake.url).getJobLogs({ ...repoInput, jobId: 5 })).toBe("job log text");
      expect(fake.calls[0]?.path).toBe("/repos/alice/demo/actions/jobs/5/logs");
    } finally {
      fake.close();
      logs.stop();
    }
  });

  test("global fetch removes Authorization on a cross-origin redirect", async () => {
    let receivedAuthorization: string | null = "not-requested";
    const target = Bun.serve({
      port: 0,
      fetch(request) {
        receivedAuthorization = request.headers.get("Authorization");
        return new Response("job log text");
      },
    });
    const fake = startFakeGitHub({ logUrl: `http://127.0.0.1:${target.port}/signed-log` });
    try {
      expect(await client(fake.url).getJobLogs({ ...repoInput, jobId: 5 })).toBe("job log text");
      expect(receivedAuthorization).toBeNull();
    } finally {
      fake.close();
      target.stop();
    }
  });

  test("downloads run logs as ZIP bytes without decoding them", async () => {
    const fake = startFakeGitHub();
    try {
      expect(
        Array.from(await client(fake.url).downloadRunLogsArchive({ ...repoInput, runId: 7 })),
      ).toEqual([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]);
    } finally {
      fake.close();
    }
  });

  test("finds a dispatched workflow run created after the requested time", async () => {
    const fake = startFakeGitHub();
    try {
      const run = await client(fake.url).findDispatchedRun({
        ...repoInput,
        createdAfter: "2000-01-01T00:00:00.000Z",
        timeoutMs: 0,
        now: () => 1,
      });
      expect(run?.event).toBe("workflow_dispatch");
    } finally {
      fake.close();
    }
  });

  test("skips runs that fail the caller's own test, so another workflow's run is never bound", async () => {
    const fake = startFakeGitHub();
    try {
      const none = await client(fake.url).findDispatchedRun({
        ...repoInput,
        createdAfter: "2000-01-01T00:00:00.000Z",
        timeoutMs: 0,
        now: () => 1,
        match: () => false,
      });
      expect(none).toBeNull();
    } finally {
      fake.close();
    }
  });
});

describe("GitHub API errors", () => {
  test("preserves rate-limit and retry-after details while redacting the token", async () => {
    const fake = startFakeGitHub();
    try {
      let captured: unknown;
      try {
        await client(fake.url, "bad-secret").getRepo(repoInput);
      } catch (error) {
        captured = error;
      }
      expect(captured).toBeInstanceOf(GitHubError);
      const error = captured as GitHubError;
      expect(error.status).toBe(401);
      expect(error.requestId).toBe("FAKE-1");
      expect(error.rateLimitRemaining).toBe("4999");
      expect(error.rateLimitReset).toBe("1900000000");
      expect(error.retryAfter).toBe("60");
      expect(error.message).not.toContain("bad-secret");
    } finally {
      fake.close();
    }
  });
});

describe("run artifacts", () => {
  /** An API host that answers like GitHub does: a redirect to a separate storage host. */
  function artifactHosts(bytes: Uint8Array) {
    const seen = { storageAuth: "unset" as string | null, apiAuth: null as string | null };
    const storage = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        seen.storageAuth = req.headers.get("authorization");
        return new Response(bytes as unknown as BodyInit);
      },
    });
    const api = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        seen.apiAuth = req.headers.get("authorization");
        if (url.pathname === "/repos/alice/demo/actions/runs/7/artifacts")
          return Response.json({
            total_count: 2,
            artifacts: [
              { id: 5, name: "ezzo-report-1", size_in_bytes: bytes.byteLength, expired: false },
              { id: 6, name: "old", size_in_bytes: 10, expired: true },
            ],
          });
        if (url.pathname === "/repos/alice/demo/actions/artifacts/5/zip")
          return new Response(null, {
            status: 302,
            headers: { location: `http://127.0.0.1:${storage.port}/blob?sig=abc` },
          });
        if (url.pathname === "/repos/alice/demo/actions/artifacts/9/zip")
          return new Response(null, {
            status: 302,
            headers: { location: "http://evil.example/x" },
          });
        return new Response("{}", { status: 404 });
      },
    });
    return {
      url: `http://127.0.0.1:${api.port}`,
      seen,
      close() {
        api.stop(true);
        storage.stop(true);
      },
    };
  }

  test("lists a run's artifacts", async () => {
    const host = artifactHosts(new Uint8Array([1, 2, 3]));
    try {
      const list = await client(host.url).listRunArtifacts({ ...repoInput, runId: 7 });
      expect(list).toEqual([
        { id: 5, name: "ezzo-report-1", sizeInBytes: 3, expired: false },
        { id: 6, name: "old", sizeInBytes: 10, expired: true },
      ]);
    } finally {
      host.close();
    }
  });

  test("downloads an artifact through GitHub's redirect without sending the token to the storage host", async () => {
    const host = artifactHosts(new Uint8Array([9, 8, 7, 6]));
    try {
      const bytes = await client(host.url, "secret-token").downloadArtifact({
        ...repoInput,
        artifactId: 5,
        maxBytes: 100,
      });
      expect([...bytes]).toEqual([9, 8, 7, 6]);
      expect(host.seen.apiAuth).toBe("Bearer secret-token");
      expect(host.seen.storageAuth).toBeNull();
    } finally {
      host.close();
    }
  });

  test("stops a download that is larger than allowed", async () => {
    const host = artifactHosts(new Uint8Array(5000));
    try {
      await expect(
        client(host.url).downloadArtifact({ ...repoInput, artifactId: 5, maxBytes: 1000 }),
      ).rejects.toThrow("larger than allowed");
    } finally {
      host.close();
    }
  });

  test("refuses a redirect to a plain-HTTP host that is not local", async () => {
    const host = artifactHosts(new Uint8Array([1]));
    try {
      await expect(
        client(host.url).downloadArtifact({ ...repoInput, artifactId: 9, maxBytes: 100 }),
      ).rejects.toThrow("not HTTPS");
    } finally {
      host.close();
    }
  });
});

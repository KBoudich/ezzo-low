import type { Files } from "@ezzo-low/graph";
import { z } from "zod";

const API_VERSION = "2022-11-28";
const repoSchema = z.object({
  name: z.string(),
  full_name: z.string(),
  id: z.number(),
  owner: z.object({ login: z.string(), id: z.number() }),
});
const refSchema = z.object({ object: z.object({ sha: z.string() }) });
const commitSchema = z.object({
  sha: z.string(),
  tree: z.object({ sha: z.string() }),
  parents: z.array(z.object({ sha: z.string() })).optional(),
});
const treeSchema = z.object({
  tree: z.array(
    z.object({
      path: z.string(),
      sha: z.string().nullable().optional(),
      type: z.string().optional(),
      mode: z.string().optional(),
    }),
  ),
});
const shaSchema = z.object({ sha: z.string() });
const runSchema = z.object({
  id: z.number(),
  name: z.string().nullable().optional(),
  head_branch: z.string().nullable().optional(),
  head_sha: z.string(),
  run_number: z.number(),
  event: z.string(),
  status: z.string(),
  conclusion: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  html_url: z.string().optional(),
  workflow_id: z.number().optional(),
});
const runsSchema = z.object({ total_count: z.number(), workflow_runs: z.array(runSchema) });
const jobSchema = z.object({
  id: z.number(),
  run_id: z.number(),
  name: z.string(),
  status: z.string(),
  conclusion: z.string().nullable(),
  started_at: z.string().nullable().optional(),
  completed_at: z.string().nullable().optional(),
  steps: z
    .array(
      z.object({
        name: z.string(),
        status: z.string(),
        conclusion: z.string().nullable(),
        number: z.number(),
      }),
    )
    .optional(),
});
const jobsSchema = z.object({ total_count: z.number(), jobs: z.array(jobSchema) });

/** Options for the fetch-based GitHub REST client. */
export type GitHubClientOptions = {
  getToken?: () => Promise<string>;
  token?: string;
  baseUrl?: string;
  fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  userAgent: string;
};
/** GitHub repository identity, including numeric IDs needed for OIDC subjects. */
export type RepoIdentity = { owner: string; repo: string; id: number; ownerId: number };
/** Workflow run fields used by deployment monitoring. */
export type WorkflowRun = z.infer<typeof runSchema>;
/** A workflow job with its individual steps. */
export type WorkflowJob = z.infer<typeof jobSchema>;
/** Details attached to failed GitHub API responses. */
export type GitHubErrorDetails = {
  status: number;
  requestId: string | null;
  rateLimitRemaining: string | null;
  rateLimitReset: string | null;
  retryAfter: string | null;
};

/** GitHub API error with safe message text and request/rate-limit metadata. */
export class GitHubError extends Error {
  readonly status: number;
  readonly requestId: string | null;
  readonly rateLimitRemaining: string | null;
  readonly rateLimitReset: string | null;
  readonly retryAfter: string | null;
  constructor(message: string, details: GitHubErrorDetails) {
    super(message);
    this.name = "GitHubError";
    this.status = details.status;
    this.requestId = details.requestId;
    this.rateLimitRemaining = details.rateLimitRemaining;
    this.rateLimitReset = details.rateLimitReset;
    this.retryAfter = details.retryAfter;
  }
}

function safeMessage(message: string, token: string): string {
  return token ? message.split(token).join("[redacted]") : message;
}

function parseLinkNext(header: string | null): string | null {
  if (!header) return null;
  for (const part of header.split(",")) {
    const match = /^\s*<([^>]+)>;\s*rel="?([^";]+)"?/.exec(part);
    if (match?.[2]?.split(" ").includes("next")) return match[1] ?? null;
  }
  return null;
}

/** Builds an API client that uses only fetch and web standard APIs. */
export function createGitHubClient(options: GitHubClientOptions) {
  const requestFetch = options.fetch ?? fetch;
  const baseUrl = (options.baseUrl ?? "https://api.github.com").replace(/\/$/, "");
  async function token(): Promise<string> {
    if (options.getToken) return options.getToken();
    if (options.token) return options.token;
    throw new Error("A GitHub token or token provider is required");
  }
  async function throwApiError(
    response: Response,
    accessToken: string,
    path: string,
  ): Promise<never> {
    let message = `GitHub request failed with status ${response.status}`;
    try {
      const body: unknown = await response.json();
      const parsed = z.object({ message: z.string() }).safeParse(body);
      if (parsed.success) message = parsed.data.message;
    } catch {
      // A non-JSON error response still retains status and headers.
    }
    if (
      (response.status === 403 || response.status === 404) &&
      path.includes(".github/workflows/")
    ) {
      message = "GitHub denied workflow file access; the GitHub App needs the Workflows permission";
    }
    throw new GitHubError(safeMessage(message, accessToken), {
      status: response.status,
      requestId: response.headers.get("x-github-request-id"),
      rateLimitRemaining: response.headers.get("x-ratelimit-remaining"),
      rateLimitReset: response.headers.get("x-ratelimit-reset"),
      retryAfter: response.headers.get("retry-after"),
    });
  }
  async function request<T>(
    path: string,
    init: RequestInit = {},
    parse?: (value: unknown) => T,
  ): Promise<T> {
    const accessToken = await token();
    const headers = new Headers(init.headers);
    headers.set("Accept", "application/vnd.github+json");
    headers.set("Authorization", `Bearer ${accessToken}`);
    headers.set("X-GitHub-Api-Version", API_VERSION);
    headers.set("User-Agent", options.userAgent);
    if (init.body !== undefined) headers.set("Content-Type", "application/json");
    const response = await requestFetch(path.startsWith("http") ? path : `${baseUrl}${path}`, {
      ...init,
      headers,
    });
    if (!response.ok) await throwApiError(response, accessToken, path);
    if (response.status === 204 || response.status === 302) return undefined as T;
    if (!parse) return undefined as T;
    const result = parse(await response.json());
    return result;
  }
  async function paginate<T>(
    path: string,
    parse: (value: unknown) => T[],
    maxPages = 20,
  ): Promise<T[]> {
    const collected: T[] = [];
    let next: string | null = path;
    for (let page = 0; page < maxPages && next; page += 1) {
      const url = next;
      const accessToken = await token();
      const response = await requestFetch(url.startsWith("http") ? url : `${baseUrl}${url}`, {
        headers: awaitHeaders(accessToken, options.userAgent),
      });
      if (!response.ok) await throwApiError(response, accessToken, url);
      collected.push(...parse(await response.json()));
      next = parseLinkNext(response.headers.get("Link"));
    }
    return collected;
  }
  function awaitHeaders(accessToken: string, userAgent: string): Headers {
    return new Headers({
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${accessToken}`,
      "X-GitHub-Api-Version": API_VERSION,
      "User-Agent": userAgent,
    });
  }
  const repoPath = ({ owner, repo }: { owner: string; repo: string }): string =>
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

  return {
    /** Creates an initialized repository for the authenticated user and returns its OIDC identity. */
    async createRepoForAuthenticatedUser(name: string, isPrivate = true): Promise<RepoIdentity> {
      const response = await request(
        "/user/repos",
        // An initial commit creates the branch/ref required by subsequent Git Data API writes.
        { method: "POST", body: JSON.stringify({ name, private: isPrivate, auto_init: true }) },
        (v) => repoSchema.parse(v),
      );
      return {
        owner: response.owner.login,
        repo: response.name,
        id: response.id,
        ownerId: response.owner.id,
      };
    },
    /** Creates an initialized organization repository and returns its OIDC identity. */
    async createRepoInOrg(org: string, name: string, isPrivate = true): Promise<RepoIdentity> {
      const response = await request(
        `/orgs/${encodeURIComponent(org)}/repos`,
        // An initial commit creates the branch/ref required by subsequent Git Data API writes.
        { method: "POST", body: JSON.stringify({ name, private: isPrivate, auto_init: true }) },
        (v) => repoSchema.parse(v),
      );
      return {
        owner: response.owner.login,
        repo: response.name,
        id: response.id,
        ownerId: response.owner.id,
      };
    },
    /** Reads repository names and numeric IDs required to construct OIDC trust subjects. */
    async getRepo(input: { owner: string; repo: string }): Promise<RepoIdentity> {
      const data = await request(repoPath(input), {}, (v) => repoSchema.parse(v));
      return { owner: data.owner.login, repo: data.name, id: data.id, ownerId: data.owner.id };
    },
    /** Deletes a repository. */
    async deleteRepo(input: { owner: string; repo: string }): Promise<void> {
      await request(repoPath(input), { method: "DELETE" });
    },
    /** Commits changed paths through Git Data API; null values delete paths and no-op edits return the current SHA. */
    async commitFiles(input: {
      owner: string;
      repo: string;
      branch: string;
      message: string;
      files: Record<string, string | null>;
    }): Promise<string> {
      const base = repoPath(input);
      const ref = await request(
        `${base}/git/ref/heads/${encodeURIComponent(input.branch)}`,
        {},
        (v) => refSchema.parse(v),
      );
      const head = await request(`${base}/git/commits/${ref.object.sha}`, {}, (v) =>
        commitSchema.parse(v),
      );
      const currentTree = await request(`${base}/git/trees/${head.tree.sha}?recursive=1`, {}, (v) =>
        treeSchema.parse(v),
      );
      const existing = new Map(currentTree.tree.map((entry) => [entry.path, entry.sha ?? null]));
      const changes: Array<{ path: string; mode: string; type: "blob"; sha: string | null }> = [];
      for (const [path, content] of Object.entries(input.files)) {
        if (content === null) {
          if (existing.has(path)) changes.push({ path, mode: "100644", type: "blob", sha: null });
          continue;
        }
        const currentSha = existing.get(path);
        const expectedSha = await blobSha(content);
        if (currentSha === expectedSha) continue;
        try {
          const blob = await request(
            `${base}/git/blobs`,
            {
              method: "POST",
              body: JSON.stringify({ content: base64Utf8(content), encoding: "base64" }),
            },
            (v) => shaSchema.parse(v),
          );
          changes.push({ path, mode: "100644", type: "blob", sha: blob.sha });
        } catch (error) {
          if (
            path.startsWith(".github/workflows/") &&
            error instanceof GitHubError &&
            [403, 404].includes(error.status)
          ) {
            throw new GitHubError(
              "GitHub denied workflow file access; the GitHub App needs the Workflows permission",
              {
                status: error.status,
                requestId: error.requestId,
                rateLimitRemaining: error.rateLimitRemaining,
                rateLimitReset: error.rateLimitReset,
                retryAfter: error.retryAfter,
              },
            );
          }
          throw error;
        }
      }
      if (changes.length === 0) return ref.object.sha;
      let tree: { sha: string };
      try {
        tree = await request(
          `${base}/git/trees`,
          { method: "POST", body: JSON.stringify({ base_tree: head.tree.sha, tree: changes }) },
          (v) => shaSchema.parse(v),
        );
      } catch (error) {
        if (
          Object.keys(input.files).some((path) => path.startsWith(".github/workflows/")) &&
          error instanceof GitHubError &&
          [403, 404].includes(error.status)
        ) {
          throw new GitHubError(
            "GitHub denied workflow file access; the GitHub App needs the Workflows permission",
            {
              status: error.status,
              requestId: error.requestId,
              rateLimitRemaining: error.rateLimitRemaining,
              rateLimitReset: error.rateLimitReset,
              retryAfter: error.retryAfter,
            },
          );
        }
        throw error;
      }
      const commit = await request(
        `${base}/git/commits`,
        {
          method: "POST",
          body: JSON.stringify({
            message: input.message,
            tree: tree.sha,
            parents: [ref.object.sha],
          }),
        },
        (v) => shaSchema.parse(v),
      );
      await request(`${base}/git/refs/heads/${encodeURIComponent(input.branch)}`, {
        method: "PATCH",
        body: JSON.stringify({ sha: commit.sha }),
      });
      return commit.sha;
    },
    /** Creates or updates a repository Actions variable by trying create then update on conflict. */
    async setActionsVariable(input: {
      owner: string;
      repo: string;
      name: string;
      value: string;
    }): Promise<void> {
      const path = `${repoPath(input)}/actions/variables`;
      try {
        await request(path, {
          method: "POST",
          body: JSON.stringify({ name: input.name, value: input.value }),
        });
      } catch (error) {
        if (!(error instanceof GitHubError) || error.status !== 409) throw error;
        await request(`${path}/${encodeURIComponent(input.name)}`, {
          method: "PATCH",
          body: JSON.stringify({ name: input.name, value: input.value }),
        });
      }
    },
    /** Dispatches a workflow and resolves after GitHub acknowledges the request with 204. */
    async dispatchWorkflow(input: {
      owner: string;
      repo: string;
      workflow: string | number;
      ref: string;
      inputs?: Record<string, string>;
    }): Promise<void> {
      await request(
        `${repoPath(input)}/actions/workflows/${encodeURIComponent(input.workflow)}/dispatches`,
        { method: "POST", body: JSON.stringify({ ref: input.ref, inputs: input.inputs ?? {} }) },
      );
    },
    /** Lists workflow runs across Link-header pages, up to the supplied page cap. */
    async listWorkflowRuns(input: {
      owner: string;
      repo: string;
      event?: string;
      createdAfter?: string;
      perPage?: number;
      maxPages?: number;
    }): Promise<WorkflowRun[]> {
      const query = new URLSearchParams();
      if (input.event) query.set("event", input.event);
      if (input.createdAfter) query.set("created", `>=${input.createdAfter}`);
      query.set("per_page", String(input.perPage ?? 100));
      return paginate(
        `${repoPath(input)}/actions/runs?${query}`,
        (v) => runsSchema.parse(v).workflow_runs,
        input.maxPages ?? 20,
      );
    },
    /** Finds a run created after the timestamp by polling without sleeping when the injected clock advances. */
    async findDispatchedRun(input: {
      owner: string;
      repo: string;
      workflow?: string | number;
      createdAfter: string;
      timeoutMs?: number;
      pollIntervalMs?: number;
      now?: () => number;
    }): Promise<WorkflowRun | null> {
      const start = (input.now ?? Date.now)();
      const timeout = input.timeoutMs ?? 30_000;
      const pollInterval = input.pollIntervalMs ?? 5_000;
      do {
        const runs = await this.listWorkflowRuns({
          owner: input.owner,
          repo: input.repo,
          event: "workflow_dispatch",
          createdAfter: input.createdAfter,
        });
        const match = runs.find(
          (run) =>
            Date.parse(run.created_at) >= Date.parse(input.createdAfter) &&
            (input.workflow === undefined || run.workflow_id === Number(input.workflow)),
        );
        if (match) return match;
        const remaining = timeout - ((input.now ?? Date.now)() - start);
        if (remaining > 0 && pollInterval > 0) {
          await new Promise<void>((resolve) =>
            setTimeout(resolve, Math.min(remaining, pollInterval)),
          );
        }
      } while ((input.now ?? Date.now)() - start < timeout);
      return null;
    },
    /** Gets a workflow run by numeric ID. */
    async getWorkflowRun(input: {
      owner: string;
      repo: string;
      runId: number;
    }): Promise<WorkflowRun> {
      return request(`${repoPath(input)}/actions/runs/${input.runId}`, {}, (v) =>
        runSchema.parse(v),
      );
    },
    /** Lists jobs, preserving their individual step summaries. */
    async listRunJobs(input: {
      owner: string;
      repo: string;
      runId: number;
    }): Promise<WorkflowJob[]> {
      return paginate(
        `${repoPath(input)}/actions/runs/${input.runId}/jobs?per_page=100`,
        (v) => jobsSchema.parse(v).jobs,
      );
    },
    /** Downloads logs while following GitHub's cross-origin 302 without forwarding authorization. */
    async getJobLogs(input: { owner: string; repo: string; runId: number }): Promise<string> {
      const accessToken = await token();
      const response = await requestFetch(
        `${baseUrl}${repoPath(input)}/actions/runs/${input.runId}/logs`,
        { redirect: "manual", headers: awaitHeaders(accessToken, options.userAgent) },
      );
      if (!response.ok && response.status !== 302)
        await throwApiError(response, accessToken, "/actions/logs");
      if (response.status !== 302)
        throw new GitHubError(`Expected log redirect, received status ${response.status}`, {
          status: response.status,
          requestId: response.headers.get("x-github-request-id"),
          rateLimitRemaining: response.headers.get("x-ratelimit-remaining"),
          rateLimitReset: response.headers.get("x-ratelimit-reset"),
          retryAfter: response.headers.get("retry-after"),
        });
      const location = response.headers.get("Location");
      if (!location)
        throw new GitHubError("GitHub log redirect did not include a location", {
          status: 302,
          requestId: null,
          rateLimitRemaining: null,
          rateLimitReset: null,
          retryAfter: null,
        });
      // A fresh header set is essential: GitHub's signed log URL may use a different host.
      const logResponse = await requestFetch(location, {
        headers: new Headers({ "User-Agent": options.userAgent }),
      });
      if (!logResponse.ok)
        throw new GitHubError(`Log download failed with status ${logResponse.status}`, {
          status: logResponse.status,
          requestId: logResponse.headers.get("x-github-request-id"),
          rateLimitRemaining: null,
          rateLimitReset: null,
          retryAfter: null,
        });
      return logResponse.text();
    },
    /** Cancels a queued or in-progress workflow run. */
    async cancelRun(input: { owner: string; repo: string; runId: number }): Promise<void> {
      await request(`${repoPath(input)}/actions/runs/${input.runId}/cancel`, { method: "POST" });
    },
    /** Reruns only failed jobs in a workflow run. */
    async rerunFailedJobs(input: { owner: string; repo: string; runId: number }): Promise<void> {
      await request(`${repoPath(input)}/actions/runs/${input.runId}/rerun-failed-jobs`, {
        method: "POST",
      });
    },
  };
}

function base64Utf8(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

async function blobSha(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(
    `blob ${new TextEncoder().encode(value).length}\0${value}`,
  );
  const digest = await crypto.subtle.digest("SHA-1", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The GitHub client's project-file input type. */
export type ProjectFiles = Files;

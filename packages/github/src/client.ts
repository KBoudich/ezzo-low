import type { Files } from "@ezzo-low/graph";
import type { paths } from "@octokit/openapi-types";
import { z } from "zod";

const REQUEST_TIMEOUT_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;
const API_VERSION = "2022-11-28"; // The coordinator will verify this with x-github-api-version-selected.
const repoSchema = z.object({
  name: z.string(),
  full_name: z.string(),
  id: z.number(),
  owner: z.object({ login: z.string(), id: z.number() }),
  default_branch: z.string().optional(),
});
const userSchema = z.object({ login: z.string() });
const refSchema = z.object({ object: z.object({ sha: z.string() }) });
const commitSchema = z.object({
  sha: z.string(),
  tree: z.object({ sha: z.string() }),
});
const treeSchema = z.object({
  truncated: z.boolean().optional(),
  tree: z.array(z.object({ path: z.string(), sha: z.string().nullable().optional() })),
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
  run_attempt: z.number().optional(),
  /** When this attempt started. A re-run keeps `created_at` but changes this. */
  run_started_at: z.string().optional(),
  /** The workflow file, such as `.github/workflows/deploy.yml`. */
  path: z.string().optional(),
  actor: z.object({ login: z.string() }).nullable().optional(),
});
const runsSchema = z.object({ total_count: z.number(), workflow_runs: z.array(runSchema) });
const artifactsSchema = z.object({
  artifacts: z.array(
    z.object({
      id: z.number(),
      name: z.string(),
      size_in_bytes: z.number(),
      expired: z.boolean(),
    }),
  ),
});
export type RunArtifact = { id: number; name: string; sizeInBytes: number; expired: boolean };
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

type HttpMethod = "get" | "post" | "patch" | "delete";
type MethodFor<Path extends keyof paths> = Extract<keyof paths[Path], HttpMethod>;
type ApiRoute = { method: HttpMethod; path: string };

/** Configuration for createGitHubClient; callers provide a token source, API URL, and required User-Agent. */
export type GitHubClientOptions = {
  getToken?: () => Promise<string>;
  token?: string;
  baseUrl?: string;
  fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  userAgent: string;
};
/** Repository identity returned by repository operations, including numeric IDs needed for OIDC subjects. */
export type RepoIdentity = {
  owner: string;
  repo: string;
  id: number;
  ownerId: number;
  /** Present when GitHub reported it. */
  defaultBranch?: string;
};
/** Parsed workflow run fields returned by run listing and lookup operations. */
export type WorkflowRun = z.infer<typeof runSchema>;
/** Parsed workflow job fields, including steps returned by listRunJobs. */
export type WorkflowJob = z.infer<typeof jobSchema>;
/** Status and request metadata carried by GitHubError for failed API responses. */
export type GitHubErrorDetails = {
  status: number;
  requestId: string | null;
  rateLimitRemaining: string | null;
  rateLimitReset: string | null;
  retryAfter: string | null;
};

/** GitHub API error with token-redacted message text and request/rate-limit metadata; constructed for non-2xx responses. */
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

// A fake and its client can share the same wrong assumptions; only the OpenAPI paths type is independent.
function endpoint<Path extends keyof paths, Method extends MethodFor<Path>>(
  method: Method,
  path: Path,
  parameters: Record<string, string | number> = {},
): ApiRoute {
  const filledPath = String(path).replace(/\{([^}]+)\}/g, (_placeholder, name: string) => {
    const value = parameters[name];
    if (value === undefined) throw new Error(`Missing URL parameter: ${name}`);
    // Git refs contain slash-separated components; preserve those separators but encode each name.
    return name === "ref"
      ? String(value).split("/").map(encodeURIComponent).join("/")
      : encodeURIComponent(String(value));
  });
  return { method, path: filledPath };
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

/** Returns repository and Actions methods backed by fetch; API failures throw GitHubError and missing credentials throw Error. */
export function createGitHubClient(options: GitHubClientOptions) {
  const requestFetch = options.fetch ?? fetch;
  const baseUrl = (options.baseUrl ?? "https://api.github.com").replace(/\/+$/, "");
  const baseOrigin = new URL(baseUrl).origin;
  const apiUrl = (path: string) => new URL(path.replace(/^\/+/, ""), `${baseUrl}/`);

  async function send<T>(
    route: ApiRoute,
    init: Omit<RequestInit, "method"> = {},
    parse?: (value: unknown) => T,
    absoluteUrl?: string,
    read?: (response: Response) => Promise<T>,
  ): Promise<T> {
    const target = absoluteUrl ? new URL(absoluteUrl) : apiUrl(route.path);
    if (target.origin !== baseOrigin) {
      throw new GitHubError(
        "Pagination link was refused because it points outside the configured API origin",
        {
          status: 0,
          requestId: null,
          rateLimitRemaining: null,
          rateLimitReset: null,
          retryAfter: null,
        },
      );
    }
    const accessToken = options.getToken
      ? await options.getToken()
      : (options.token ??
        (() => {
          throw new Error("A GitHub token or token provider is required");
        })());
    const headers = new Headers(init.headers);
    headers.set("Accept", "application/vnd.github+json");
    headers.set("Authorization", `Bearer ${accessToken}`);
    headers.set("X-GitHub-Api-Version", API_VERSION);
    headers.set("User-Agent", options.userAgent);
    if (init.body !== undefined) headers.set("Content-Type", "application/json");
    // No call may hang for ever: one stalled request would hold a caller's lock.
    const response = await requestFetch(target, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      ...init,
      method: route.method,
      headers,
    });
    const manualRedirect =
      init.redirect === "manual" && response.status >= 300 && response.status < 400;
    if (!response.ok && !manualRedirect) {
      let message = `GitHub request failed with status ${response.status}`;
      try {
        const body: unknown = await response.json();
        const parsed = z.object({ message: z.string() }).safeParse(body);
        if (parsed.success) message = parsed.data.message;
      } catch {
        // Preserve status and rate-limit metadata when GitHub returns a non-JSON error body.
      }
      throw new GitHubError(safeMessage(message, accessToken), {
        status: response.status,
        requestId: response.headers.get("x-github-request-id"),
        rateLimitRemaining: response.headers.get("x-ratelimit-remaining"),
        rateLimitReset: response.headers.get("x-ratelimit-reset"),
        retryAfter: response.headers.get("retry-after"),
      });
    }
    if (response.status === 204) return undefined as T;
    if (read) return read(response);
    return parse ? parse(await response.json()) : (undefined as T);
  }

  // All endpoint calls go through the typed endpoint() constructor. Pagination uses the same route
  // type and separately validates each server-provided next URL before send() can add credentials.
  async function paginated<T>(route: ApiRoute, parse: (value: unknown) => T[], maxPages: number) {
    const collected: T[] = [];
    let next: string | null = apiUrl(route.path).toString();
    for (let page = 0; page < maxPages && next; page += 1) {
      const target = new URL(next);
      if (target.origin !== baseOrigin) {
        throw new GitHubError(
          "Pagination link was refused because it points outside the configured API origin",
          {
            status: 0,
            requestId: null,
            rateLimitRemaining: null,
            rateLimitReset: null,
            retryAfter: null,
          },
        );
      }
      const result = await send(route, {}, undefined, target.toString(), async (response) => ({
        values: parse(await response.json()),
        next: parseLinkNext(response.headers.get("Link")),
      }));
      collected.push(...result.values);
      next = page + 1 < maxPages && result.next ? new URL(result.next, target).toString() : null;
    }
    return collected;
  }

  const repo = (owner: string, name: string) => ({ owner, repo: name });
  const identity = (data: z.infer<typeof repoSchema>): RepoIdentity => ({
    owner: data.owner.login,
    repo: data.name,
    id: data.id,
    ownerId: data.owner.id,
    ...(data.default_branch ? { defaultBranch: data.default_branch } : {}),
  });
  const workflowPermissionError = (error: unknown): never => {
    if (error instanceof GitHubError && [403, 404].includes(error.status)) {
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
  };

  return {
    /** Creates an initialized repository for the authenticated user and returns its OIDC identity. */
    async createRepoForAuthenticatedUser(name: string, isPrivate = true): Promise<RepoIdentity> {
      const result = await send(
        endpoint("post", "/user/repos"),
        {
          // Git Data API cannot create a branch in an empty repo, so seed the repository first.
          body: JSON.stringify({ name, private: isPrivate, auto_init: true }),
        },
        (value) => repoSchema.parse(value),
      );
      return identity(result);
    },
    /** Creates an initialized organization repository and returns its OIDC identity. */
    async createRepoInOrg(org: string, name: string, isPrivate = true): Promise<RepoIdentity> {
      const result = await send(
        endpoint("post", "/orgs/{org}/repos", { org }),
        {
          // Git Data API cannot create a branch in an empty repo, so seed the repository first.
          body: JSON.stringify({ name, private: isPrivate, auto_init: true }),
        },
        (value) => repoSchema.parse(value),
      );
      return identity(result);
    },
    /** Reads repository names and numeric IDs required to construct OIDC trust subjects. */
    async getRepo(input: { owner: string; repo: string }): Promise<RepoIdentity> {
      const result = await send(endpoint("get", "/repos/{owner}/{repo}", input), {}, (v) =>
        repoSchema.parse(v),
      );
      return identity(result);
    },
    /** The login of the account the token belongs to. */
    async getAuthenticatedLogin(): Promise<string> {
      const user = await send(endpoint("get", "/user"), {}, (v) => userSchema.parse(v));
      return user.login;
    },
    /** Deletes a repository. */
    async deleteRepo(input: { owner: string; repo: string }): Promise<void> {
      await send(endpoint("delete", "/repos/{owner}/{repo}", input));
    },
    /** Commits changed paths through Git Data API; null values delete paths and no-op edits return the current SHA. */
    async commitFiles(input: {
      owner: string;
      repo: string;
      branch: string;
      message: string;
      files: Record<string, string | null>;
    }): Promise<string> {
      const repoParams = repo(input.owner, input.repo);
      const ref = await send(
        endpoint("get", "/repos/{owner}/{repo}/git/ref/{ref}", {
          ...repoParams,
          ref: `heads/${input.branch}`,
        }),
        {},
        (v) => refSchema.parse(v),
      );
      const head = await send(
        endpoint("get", "/repos/{owner}/{repo}/git/commits/{commit_sha}", {
          ...repoParams,
          commit_sha: ref.object.sha,
        }),
        {},
        (v) => commitSchema.parse(v),
      );
      const treeRoute = endpoint("get", "/repos/{owner}/{repo}/git/trees/{tree_sha}", {
        ...repoParams,
        tree_sha: head.tree.sha,
      });
      treeRoute.path += "?recursive=1";
      const currentTree = await send(treeRoute, {}, (v) => treeSchema.parse(v));
      if (currentTree.truncated)
        throw new Error(
          "GitHub returned a truncated recursive tree; refusing to commit against an incomplete listing",
        );
      const existing = new Map(currentTree.tree.map((entry) => [entry.path, entry.sha ?? null]));
      const changes: Array<{ path: string; mode: string; type: "blob"; sha: string | null }> = [];
      for (const [path, content] of Object.entries(input.files)) {
        if (content === null) {
          if (existing.has(path)) changes.push({ path, mode: "100644", type: "blob", sha: null });
          continue;
        }
        const expectedSha = await blobSha(content);
        if (existing.get(path) === expectedSha) continue;
        try {
          const blob = await send(
            endpoint("post", "/repos/{owner}/{repo}/git/blobs", repoParams),
            {
              body: JSON.stringify({ content: base64Utf8(content), encoding: "base64" }),
            },
            (v) => shaSchema.parse(v),
          );
          changes.push({ path, mode: "100644", type: "blob", sha: blob.sha });
        } catch (error) {
          if (path.startsWith(".github/workflows/")) workflowPermissionError(error);
          throw error;
        }
      }
      if (changes.length === 0) return ref.object.sha;
      let tree: { sha: string };
      try {
        tree = await send(
          endpoint("post", "/repos/{owner}/{repo}/git/trees", repoParams),
          {
            body: JSON.stringify({ base_tree: head.tree.sha, tree: changes }),
          },
          (v) => shaSchema.parse(v),
        );
      } catch (error) {
        if (Object.keys(input.files).some((path) => path.startsWith(".github/workflows/")))
          workflowPermissionError(error);
        throw error;
      }
      const commit = await send(
        endpoint("post", "/repos/{owner}/{repo}/git/commits", repoParams),
        {
          body: JSON.stringify({
            message: input.message,
            tree: tree.sha,
            parents: [ref.object.sha],
          }),
        },
        (v) => shaSchema.parse(v),
      );
      await send(
        endpoint("patch", "/repos/{owner}/{repo}/git/refs/{ref}", {
          ...repoParams,
          ref: `heads/${input.branch}`,
        }),
        { body: JSON.stringify({ sha: commit.sha }) },
      );
      return commit.sha;
    },
    /** Creates or updates a repository Actions variable; non-conflict API failures throw GitHubError. */
    async setActionsVariable(input: {
      owner: string;
      repo: string;
      name: string;
      value: string;
    }): Promise<void> {
      const params = { ...repo(input.owner, input.repo), name: input.name };
      try {
        await send(endpoint("post", "/repos/{owner}/{repo}/actions/variables", params), {
          body: JSON.stringify({ name: input.name, value: input.value }),
        });
      } catch (error) {
        if (!(error instanceof GitHubError) || error.status !== 409) throw error;
        await send(endpoint("patch", "/repos/{owner}/{repo}/actions/variables/{name}", params), {
          body: JSON.stringify({ name: input.name, value: input.value }),
        });
      }
    },
    /** Dispatches a workflow and returns after GitHub's 204 acknowledgement; API failures throw GitHubError. */
    async dispatchWorkflow(input: {
      owner: string;
      repo: string;
      workflow: string | number;
      ref: string;
      inputs?: Record<string, string>;
    }): Promise<void> {
      await send(
        endpoint("post", "/repos/{owner}/{repo}/actions/workflows/{workflow_id}/dispatches", {
          ...repo(input.owner, input.repo),
          workflow_id: input.workflow,
        }),
        { body: JSON.stringify({ ref: input.ref, inputs: input.inputs ?? {} }) },
      );
    },
    /** Returns workflow runs across Link-header pages up to the page cap; API failures throw GitHubError. */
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
      const route = endpoint(
        "get",
        "/repos/{owner}/{repo}/actions/runs",
        repo(input.owner, input.repo),
      );
      route.path += `?${query}`;
      return paginated(route, (v) => runsSchema.parse(v).workflow_runs, input.maxPages ?? 20);
    },
    /** Finds a run created after the timestamp by polling without sleeping when the injected clock advances. */
    async findDispatchedRun(input: {
      owner: string;
      repo: string;
      workflow?: string | number;
      /** Extra test a run must pass, for example its branch. The first run that matches wins. */
      match?: (run: WorkflowRun) => boolean;
      createdAfter: string;
      timeoutMs?: number;
      pollIntervalMs?: number;
      now?: () => number;
    }): Promise<WorkflowRun | null> {
      const now = input.now ?? Date.now;
      const start = now();
      const timeout = input.timeoutMs ?? 30_000;
      const pollInterval = input.pollIntervalMs ?? 5_000;
      do {
        const runs = await this.listWorkflowRuns({
          owner: input.owner,
          repo: input.repo,
          event: "workflow_dispatch",
          createdAfter: input.createdAfter,
        });
        const found = runs.find(
          (run) =>
            Date.parse(run.created_at) >= Date.parse(input.createdAfter) &&
            (input.workflow === undefined || run.workflow_id === Number(input.workflow)) &&
            (input.match === undefined || input.match(run)),
        );
        if (found) return found;
        const remaining = timeout - (now() - start);
        if (remaining > 0 && pollInterval > 0)
          await new Promise<void>((resolve) =>
            setTimeout(resolve, Math.min(remaining, pollInterval)),
          );
      } while (now() - start < timeout);
      return null;
    },
    /** Returns a workflow run by numeric ID; API failures throw GitHubError. */
    async getWorkflowRun(input: {
      owner: string;
      repo: string;
      runId: number;
    }): Promise<WorkflowRun> {
      return send(
        endpoint("get", "/repos/{owner}/{repo}/actions/runs/{run_id}", {
          ...repo(input.owner, input.repo),
          run_id: input.runId,
        }),
        {},
        (v) => runSchema.parse(v),
      );
    },
    /** Returns jobs and their step summaries; API failures throw GitHubError. */
    async listRunJobs(input: {
      owner: string;
      repo: string;
      runId: number;
      maxPages?: number;
    }): Promise<WorkflowJob[]> {
      const route = endpoint("get", "/repos/{owner}/{repo}/actions/runs/{run_id}/jobs", {
        ...repo(input.owner, input.repo),
        run_id: input.runId,
      });
      route.path += "?per_page=100";
      return paginated(route, (v) => jobsSchema.parse(v).jobs, input.maxPages ?? 20);
    },
    /** Returns one job's plain-text log after the signed redirect; API or download failures throw GitHubError. */
    async getJobLogs(input: { owner: string; repo: string; jobId: number }): Promise<string> {
      const route = endpoint("get", "/repos/{owner}/{repo}/actions/jobs/{job_id}/logs", {
        ...repo(input.owner, input.repo),
        job_id: input.jobId,
      });
      // Fetch Standard § 4.5 HTTP-redirect fetch removes CORS non-wildcard request-header names
      // (including Authorization) on cross-origin redirects: https://fetch.spec.whatwg.org/#http-redirect-fetch
      return send(route, {}, undefined, undefined, (response) => response.text());
    },
    /** Returns the run's ZIP log archive as unchanged bytes; API or download failures throw GitHubError. */
    async downloadRunLogsArchive(input: {
      owner: string;
      repo: string;
      runId: number;
    }): Promise<Uint8Array> {
      const route = endpoint("get", "/repos/{owner}/{repo}/actions/runs/{run_id}/logs", {
        ...repo(input.owner, input.repo),
        run_id: input.runId,
      });
      return send(
        route,
        {},
        undefined,
        undefined,
        async (response) => new Uint8Array(await response.arrayBuffer()),
      );
    },
    /** Lists the artifacts a workflow run uploaded (the latest attempt's, and earlier attempts' by name). */
    async listRunArtifacts(input: {
      owner: string;
      repo: string;
      runId: number;
    }): Promise<RunArtifact[]> {
      const route = endpoint("get", "/repos/{owner}/{repo}/actions/runs/{run_id}/artifacts", {
        ...repo(input.owner, input.repo),
        run_id: input.runId,
      });
      return send(route, {}, (value) =>
        artifactsSchema.parse(value).artifacts.map((a) => ({
          id: a.id,
          name: a.name,
          sizeInBytes: a.size_in_bytes,
          expired: a.expired,
        })),
      );
    },
    /**
     * Downloads an artifact's ZIP. GitHub answers with a redirect to its storage host; the redirect is
     * followed by hand and the token is never sent there. The download stops at `maxBytes`.
     */
    async downloadArtifact(input: {
      owner: string;
      repo: string;
      artifactId: number;
      maxBytes: number;
    }): Promise<Uint8Array> {
      const route = endpoint(
        "get",
        "/repos/{owner}/{repo}/actions/artifacts/{artifact_id}/{archive_format}",
        {
          ...repo(input.owner, input.repo),
          artifact_id: input.artifactId,
          archive_format: "zip",
        },
      );
      return send(route, { redirect: "manual" }, undefined, undefined, async (response) => {
        const location = response.headers.get("location");
        if (!location)
          throw new GitHubError("The artifact download did not redirect to storage", {
            status: response.status,
            requestId: response.headers.get("x-github-request-id"),
            rateLimitRemaining: null,
            rateLimitReset: null,
            retryAfter: null,
          });
        const target = new URL(location, apiUrl(route.path));
        const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(target.hostname);
        if (target.protocol !== "https:" && !loopback)
          throw new GitHubError("The artifact download redirected somewhere that is not HTTPS", {
            status: 0,
            requestId: null,
            rateLimitRemaining: null,
            rateLimitReset: null,
            retryAfter: null,
          });
        // No Authorization header: the storage URL carries its own signature.
        const download = await requestFetch(target, {
          redirect: "error",
          signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
        });
        if (!download.ok || !download.body)
          throw new GitHubError(`The artifact download failed with status ${download.status}`, {
            status: download.status,
            requestId: null,
            rateLimitRemaining: null,
            rateLimitReset: null,
            retryAfter: null,
          });
        const chunks: Uint8Array[] = [];
        let total = 0;
        const reader = download.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > input.maxBytes) {
            await reader.cancel();
            throw new GitHubError("The artifact is larger than allowed", {
              status: 0,
              requestId: null,
              rateLimitRemaining: null,
              rateLimitReset: null,
              retryAfter: null,
            });
          }
          chunks.push(value);
        }
        const out = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          out.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return out;
      });
    },
    /** Deletes a run artifact. */
    async deleteArtifact(input: {
      owner: string;
      repo: string;
      artifactId: number;
    }): Promise<void> {
      await send(
        endpoint("delete", "/repos/{owner}/{repo}/actions/artifacts/{artifact_id}", {
          ...repo(input.owner, input.repo),
          artifact_id: input.artifactId,
        }),
      );
    },
    /** Cancels a queued or in-progress workflow run. */
    async cancelRun(input: { owner: string; repo: string; runId: number }): Promise<void> {
      await send(
        endpoint("post", "/repos/{owner}/{repo}/actions/runs/{run_id}/cancel", {
          ...repo(input.owner, input.repo),
          run_id: input.runId,
        }),
      );
    },
    /** Reruns only failed jobs in a workflow run. */
    async rerunFailedJobs(input: { owner: string; repo: string; runId: number }): Promise<void> {
      await send(
        endpoint("post", "/repos/{owner}/{repo}/actions/runs/{run_id}/rerun-failed-jobs", {
          ...repo(input.owner, input.repo),
          run_id: input.runId,
        }),
      );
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
  const data = new TextEncoder().encode(value);
  const prefix = new TextEncoder().encode(`blob ${data.length}\0`);
  const bytes = new Uint8Array(prefix.length + data.length);
  bytes.set(prefix);
  bytes.set(data, prefix.length);
  const digest = await crypto.subtle.digest("SHA-1", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Alias for the shared graph package's project-file map used by commit workflows. */
export type ProjectFiles = Files;

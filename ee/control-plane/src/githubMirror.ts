import { createInstallationTokenProvider, type InstallationTokenOptions } from "@ezzo-low/github";
import type { Graph } from "@ezzo-low/graph";
import type { GitHubMirrorAdapter } from "./app";

export interface GitHubAppMirrorOptions {
  /** GitHub App credentials (WebCrypto RS256 — runs natively on Cloudflare Workers). */
  appAuth?: Omit<InstallationTokenOptions, "installationId">;
  /** Resolves the GitHub App installation ID for a `owner/repo` string. */
  getInstallationId?: (repoFullName: string) => Promise<number>;
  /** Direct token provider override (useful for tests or personal dev tokens). */
  getToken?: (repoFullName: string) => Promise<string>;
  /** GitHub REST API base URL (default: `https://api.github.com`). */
  apiBaseUrl?: string;
  /** Custom fetch implementation for tests. */
  fetchImpl?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

function splitRepo(repoFullName: string): { owner: string; repo: string } {
  const [owner, repo] = repoFullName.split("/");
  if (!owner || !repo) throw new Error(`Invalid repoFullName: ${repoFullName}`);
  return { owner, repo };
}

function toBase64Utf8(content: string): string {
  const bytes = new TextEncoder().encode(content);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary);
}

/**
 * Production GitHub App implementation of `GitHubMirrorAdapter`:
 * - Mints short-lived GitHub App installation tokens via `@ezzo-low/github` (WebCrypto RS256)
 * - Creates/updates proposal branch `ezzo/proposal-<id>` with `lowcode/app.graph.json`
 * - Mirrors 1:1 to a GitHub Pull Request with automated FinOps/Security Impact Card Markdown
 * - Posts an `Ezzo Governance` Check Run enforcing Ezzo Challenges & Quorum Votes on GitHub
 * - Squash-merges the PR when Ezzo Quorum passes
 */
export function createGitHubAppMirror(options: GitHubAppMirrorOptions): GitHubMirrorAdapter {
  const apiBase = (options.apiBaseUrl ?? "https://api.github.com").replace(/\/+$/, "");
  const fetcher = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  const tokenProviders = new Map<number, { getToken(): Promise<string> }>();

  const resolveToken = async (repoFullName: string): Promise<string> => {
    if (options.getToken) return options.getToken(repoFullName);
    if (!options.appAuth || !options.getInstallationId) {
      throw new Error("GitHubAppMirror requires either getToken or appAuth + getInstallationId");
    }
    const installationId = await options.getInstallationId(repoFullName);
    let provider = tokenProviders.get(installationId);
    if (!provider) {
      provider = createInstallationTokenProvider({
        ...options.appAuth,
        installationId,
      });
      tokenProviders.set(installationId, provider);
    }
    return provider.getToken();
  };

  const ghRequest = async <T>(
    repoFullName: string,
    path: string,
    init: RequestInit = {},
  ): Promise<T> => {
    const token = await resolveToken(repoFullName);
    const res = await fetcher(`${apiBase}${path}`, {
      ...init,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "x-github-api-version": "2022-11-28",
        "user-agent": "ezzo-low-control-plane",
        ...(init.body ? { "content-type": "application/json" } : {}),
        ...init.headers,
      },
    });
    if (!res.ok) {
      const text = await res.text().catch(() => res.statusText);
      throw new Error(`GitHub API ${init.method ?? "GET"} ${path} failed (${res.status}): ${text}`);
    }
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  };

  const upsertBranchAndCommitGraph = async (
    repoFullName: string,
    branch: string,
    title: string,
    graph: Graph,
  ): Promise<{ defaultBranch: string; headSha: string }> => {
    const { owner, repo } = splitRepo(repoFullName);
    const repoInfo = await ghRequest<{ default_branch: string }>(
      repoFullName,
      `/repos/${owner}/${repo}`,
    );
    const defaultBranch = repoInfo.default_branch;

    // Ensure proposal branch exists (create from default branch HEAD if missing)
    let branchExists = true;
    try {
      await ghRequest(repoFullName, `/repos/${owner}/${repo}/git/ref/heads/${branch}`);
    } catch {
      branchExists = false;
    }

    if (!branchExists) {
      const baseRef = await ghRequest<{ object: { sha: string } }>(
        repoFullName,
        `/repos/${owner}/${repo}/git/ref/heads/${defaultBranch}`,
      );
      await ghRequest(repoFullName, `/repos/${owner}/${repo}/git/refs`, {
        method: "POST",
        body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: baseRef.object.sha }),
      });
    }

    // Check if `lowcode/app.graph.json` already exists on the branch to pass its blob SHA
    let existingFileSha: string | undefined;
    try {
      const existing = await ghRequest<{ sha: string }>(
        repoFullName,
        `/repos/${owner}/${repo}/contents/lowcode/app.graph.json?ref=${encodeURIComponent(branch)}`,
      );
      existingFileSha = existing.sha;
    } catch {
      existingFileSha = undefined;
    }

    const commitRes = await ghRequest<{ commit: { sha: string } }>(
      repoFullName,
      `/repos/${owner}/${repo}/contents/lowcode/app.graph.json`,
      {
        method: "PUT",
        body: JSON.stringify({
          message: `chore(ezzo): ${title}`,
          branch,
          content: toBase64Utf8(`${JSON.stringify(graph, null, 2)}\n`),
          ...(existingFileSha ? { sha: existingFileSha } : {}),
        }),
      },
    );

    return { defaultBranch, headSha: commitRes.commit.sha };
  };

  return {
    async syncPullRequest(input) {
      const { owner, repo } = splitRepo(input.repoFullName);
      const { defaultBranch, headSha } = await upsertBranchAndCommitGraph(
        input.repoFullName,
        input.branch,
        input.title,
        input.graph,
      );

      if (input.existingPrNumber) {
        await ghRequest(
          input.repoFullName,
          `/repos/${owner}/${repo}/pulls/${input.existingPrNumber}`,
          {
            method: "PATCH",
            body: JSON.stringify({ title: input.title, body: input.bodyMarkdown }),
          },
        );
        return { prNumber: input.existingPrNumber, headSha };
      }

      const pr = await ghRequest<{ number: number }>(
        input.repoFullName,
        `/repos/${owner}/${repo}/pulls`,
        {
          method: "POST",
          body: JSON.stringify({
            title: input.title,
            body: input.bodyMarkdown,
            head: input.branch,
            base: defaultBranch,
          }),
        },
      );
      return { prNumber: pr.number, headSha };
    },

    async setGovernanceCheckRun(input) {
      const { owner, repo } = splitRepo(input.repoFullName);
      await ghRequest(input.repoFullName, `/repos/${owner}/${repo}/check-runs`, {
        method: "POST",
        body: JSON.stringify({
          name: "Ezzo Governance",
          head_sha: input.headSha,
          status: "completed",
          conclusion: input.mergeable ? "success" : "action_required",
          output: {
            title: input.mergeable
              ? "Ezzo Quorum & Security Gates Passed"
              : "Ezzo Governance Checks Blocking Merge",
            summary: input.mergeable
              ? "All blocking Challenges are resolved and required Architect approvals are fresh."
              : input.reasons.map((r) => `- ${r}`).join("\n"),
          },
        }),
      });
    },

    async mergePullRequest(input) {
      const { owner, repo } = splitRepo(input.repoFullName);
      await ghRequest(input.repoFullName, `/repos/${owner}/${repo}/pulls/${input.prNumber}/merge`, {
        method: "PUT",
        body: JSON.stringify({ merge_method: "squash" }),
      });
    },
  };
}

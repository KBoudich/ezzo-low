import { credentialsFor, isRegistryProvider, PROVIDER_ORDER } from "@ezzo-low/catalog";
import type { Files, Graph } from "@ezzo-low/graph";
import { projectFiles } from "@ezzo-low/sync/project";
import { generateGitLabCiYaml } from "./gitlabMirror";

export type GitProviderKind = "github" | "gitlab";

export type GitRepoAction = "list" | "write" | "workflow";

/** Least-privilege identity-only scopes requested on initial OAuth sign-in. */
export const GIT_IDENTITY_SCOPES: Record<GitProviderKind, readonly string[]> = {
  github: ["read:user", "user:email"],
  gitlab: ["read_user"],
};

/** Minimum scopes requested during explicit incremental OAuth authorization for repo/CI actions. */
export const GIT_REPO_SCOPES: Record<GitProviderKind, readonly string[]> = {
  github: ["read:user", "user:email", "repo", "workflow"],
  gitlab: ["read_user", "api"],
};

/** Parses Better Auth / OAuth provider scope strings (comma- or space-separated). */
export function parseOAuthScopes(raw: string | null | undefined): string[] | null {
  if (!raw?.trim()) return null;
  const parts = raw
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 0 ? [...new Set(parts)] : null;
}

/** Minimum required non-identity scopes for a given provider and repository action. */
export function requiredGitScopesFor(
  provider: GitProviderKind,
  action: GitRepoAction = "workflow",
): string[] {
  if (provider === "github") {
    return action === "workflow" ? ["repo", "workflow"] : ["repo"];
  }
  return action === "list" ? ["api"] : ["api"];
}

/**
 * Returns missing scopes when `grantedScopes` is known (non-null).
 * Returns `[]` when `grantedScopes` is `null` (legacy session without stored scopes) so
 * existing sessions are validated against the upstream provider rather than falsely blocked.
 */
export function missingGitScopes(
  provider: GitProviderKind,
  grantedScopes: readonly string[] | null | undefined,
  action: GitRepoAction = "workflow",
): string[] {
  if (!grantedScopes) return [];
  const granted = new Set(grantedScopes);
  if (provider === "gitlab" && action === "list") {
    return granted.has("api") || granted.has("read_api") ? [] : ["api"];
  }
  return requiredGitScopesFor(provider, action).filter((s) => !granted.has(s));
}

export interface GitRepoSummary {
  provider: GitProviderKind;
  fullName: string;
  defaultBranch: string;
  private: boolean;
  url: string;
}

export interface GitProviderOptions {
  githubApiBaseUrl?: string;
  gitlabBaseUrl?: string;
  fetchImpl?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

export interface GitTokenResolver {
  getLinkedProviders(userId: string): Promise<GitProviderKind[]>;
  getAccessToken(userId: string, provider: GitProviderKind): Promise<string | null>;
  /**
   * Returns parsed OAuth scopes stored on the user's linked provider account, or `null`
   * when scope metadata was not recorded (e.g. legacy sessions created prior to scope tracking).
   */
  getAccountScopes?(userId: string, provider: GitProviderKind): Promise<string[] | null>;
}

function toBase64Utf8(content: string): string {
  const bytes = new TextEncoder().encode(content);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary);
}

/** Infers all SST / Pulumi registry providers required by a stack graph (including its state home). */
export function providersForGraph(graph: Graph): string[] {
  const used = new Set<string>();
  used.add(graph.app.home ?? "aws");
  for (const n of graph.nodes) {
    if (n.kind.startsWith("aws.")) used.add("aws");
    else if (n.kind.startsWith("cloudflare.")) used.add("cloudflare");
    else if (n.kind.startsWith("pulumi:")) {
      const prov = n.kind.slice("pulumi:".length).split(".")[0];
      if (prov && isRegistryProvider(prov)) used.add(prov);
    }
  }
  return PROVIDER_ORDER.filter((p) => used.has(p));
}

export function generateGitHubActionsYaml(
  stackName: string,
  options: {
    defaultStage?: string;
    awsRegion?: string;
    usesAws?: boolean;
    providers?: readonly string[];
    runsOn?: string;
  } = {},
): string {
  const defaultStage = options.defaultStage ?? "staging";
  const awsRegion = options.awsRegion ?? "us-east-1";
  const runsOn = options.runsOn?.trim() || "ubuntu-latest";
  const providers = options.providers
    ? [...options.providers]
    : options.usesAws === false
      ? []
      : ["aws"];
  const usesAws = providers.includes("aws");
  const usesCloudflare = providers.includes("cloudflare");
  const secretEnvs = credentialsFor(providers);
  const awsSteps = usesAws
    ? `      - name: Check AWS OIDC role variable
        if: \${{ vars.AWS_ROLE_ARN == '' }}
        run: |
          echo "::error::Missing repository variable AWS_ROLE_ARN. Configure your AWS OIDC IAM role in Ezzo (Step 2) or under Settings -> Secrets and variables -> Actions -> Variables."
          exit 1
      - name: Configure AWS credentials (OIDC)
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: \${{ vars.AWS_ROLE_ARN }}
          aws-region: ${awsRegion}
`
    : "";
  const cfSteps = usesCloudflare
    ? `      - name: Check Cloudflare credentials
        env:
          CF_TOKEN: \${{ secrets.CLOUDFLARE_API_TOKEN }}
          CF_ACCOUNT: \${{ vars.CLOUDFLARE_DEFAULT_ACCOUNT_ID || secrets.CLOUDFLARE_DEFAULT_ACCOUNT_ID }}
        run: |
          if [ -z "$CF_TOKEN" ]; then
            echo "::error::Missing repository secret CLOUDFLARE_API_TOKEN. Add it under Settings -> Secrets and variables -> Actions -> Secrets."
            exit 1
          fi
          if [ -z "$CF_ACCOUNT" ]; then
            echo "::error::Missing CLOUDFLARE_DEFAULT_ACCOUNT_ID. Save your Cloudflare Account ID in Ezzo (Step 2b) or add it to GitHub Actions Variables/Secrets."
            exit 1
          fi
`
    : "";
  const extraEnvLines = secretEnvs
    .map((envName) =>
      envName === "CLOUDFLARE_DEFAULT_ACCOUNT_ID"
        ? `          CLOUDFLARE_DEFAULT_ACCOUNT_ID: \${{ vars.CLOUDFLARE_DEFAULT_ACCOUNT_ID || secrets.CLOUDFLARE_DEFAULT_ACCOUNT_ID }}`
        : `          ${envName}: \${{ secrets.${envName} }}`,
    )
    .join("\n");
  return `# Generated by ezzo-low for stack "${stackName}"
name: Ezzo SST Deploy
run-name: "Ezzo SST \${{ inputs.action || 'deploy' }} (\${{ inputs.stage || '${defaultStage}' }})"

on:
  schedule:
    # Auto-remove forgotten preview stacks older than 24h so they never bill indefinitely
    - cron: "0 */6 * * *"
  workflow_dispatch:
    inputs:
      stage:
        description: SST stage name
        required: true
        default: "${defaultStage}"
      action:
        description: deploy or remove
        required: true
        default: "deploy"

permissions:
  id-token: write
  contents: read

concurrency:
  group: sst-\${{ inputs.stage || '${defaultStage}' }}
  cancel-in-progress: false

jobs:
  sst:
    runs-on: ${runsOn}
    steps:
      - uses: actions/checkout@v4
      - uses: oven-sh/setup-bun@v2
      - name: Install dependencies
        run: |
          bun install || (sleep 10 && bun install --no-cache)
          for d in packages/*; do
            if [ -f "$d/package.json" ]; then
              (cd "$d" && (bun install || (sleep 5 && bun install --no-cache)))
            fi
          done
${awsSteps}${cfSteps}      - name: Run SST
        env:
          STAGE: \${{ inputs.stage || '${defaultStage}' }}
          ACTION: \${{ github.event_name == 'schedule' && 'remove' || inputs.action || 'deploy' }}${extraEnvLines ? `\n${extraEnvLines}` : ""}
        run: |
          if [ "\${{ github.event_name }}" = "schedule" ]; then
            LAST_TS=$(git log -1 --format=%ct 2>/dev/null || echo 0)
            NOW_TS=$(date +%s)
            if [ $((NOW_TS - LAST_TS)) -lt 86400 ]; then
              echo "Preview is less than 24h old; skipping scheduled auto-remove."
              exit 0
            fi
          fi
          if [ "$ACTION" = "remove" ]; then
            bunx sst remove --stage "$STAGE" || (sleep 15 && bunx sst remove --stage "$STAGE")
          else
            set -o pipefail
            if ! bunx sst deploy --stage "$STAGE" 2>&1 | tee /tmp/sst-deploy.log; then
              if grep -q "ResourceConflictException" /tmp/sst-deploy.log; then
                echo "Transient AWS Lambda ResourceConflictException detected; retrying deploy in 15s..."
                sleep 15
                bunx sst deploy --stage "$STAGE"
              else
                exit 1
              fi
            fi
          fi
`;
}

/** Extracts deployed endpoint URLs from SST's `✓  Complete` output block in CI job logs. */
export function parseSstOutputUrls(rawLogs: string): Array<{ label: string; url: string }> {
  const ansi = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[a-zA-Z]`, "g");
  const clean = rawLogs.replace(ansi, "").replace(/\r\n/g, "\n");
  const lines = clean.split("\n");
  let startIdx = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/✓\s+Complete\b/.test(lines[i]!)) {
      startIdx = i + 1;
      break;
    }
  }
  if (startIdx === -1) return [];
  const seen = new Set<string>();
  const out: Array<{ label: string; url: string }> = [];
  for (let i = startIdx; i < Math.min(lines.length, startIdx + 40); i++) {
    const line = lines[i]!;
    if (/Post job cleanup|##\[endgroup\]/.test(line)) break;
    const m = line.match(/(?:^|\s)([A-Za-z][A-Za-z0-9_-]{1,63}):\s+(https:\/\/[^\s"'<>]+)/);
    if (m) {
      const label = m[1]!;
      const url = m[2]!.replace(/[.,;)]+$/, "");
      const key = `${label}:${url}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ label, url });
      }
    }
  }
  return out;
}

/**
 * Unified GitHub + GitLab repository & CI/CD management client using the signed-in
 * user's OAuth token (`repo`/`workflow` on GitHub, `api` on GitLab).
 */
export function createUserGitClient(options: GitProviderOptions = {}) {
  const ghApi = (options.githubApiBaseUrl ?? "https://api.github.com").replace(/\/+$/, "");
  const glApi = `${(options.gitlabBaseUrl ?? "https://gitlab.com").replace(/\/+$/, "")}/api/v4`;
  const fetcher = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));

  const ghFetch = async <T>(token: string, path: string, init: RequestInit = {}): Promise<T> => {
    const res = await fetcher(`${ghApi}${path}`, {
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
    const text = await res.text();
    if (!text) return undefined as T;
    return JSON.parse(text) as T;
  };

  const glFetch = async <T>(token: string, path: string, init: RequestInit = {}): Promise<T> => {
    const res = await fetcher(`${glApi}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        "user-agent": "ezzo-low-control-plane",
        ...(init.body ? { "content-type": "application/json" } : {}),
        ...init.headers,
      },
    });
    if (!res.ok) {
      const text = await res.text().catch(() => res.statusText);
      throw new Error(`GitLab API ${init.method ?? "GET"} ${path} failed (${res.status}): ${text}`);
    }
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    if (!text) return undefined as T;
    return JSON.parse(text) as T;
  };

  return {
    async listRepos(provider: GitProviderKind, token: string): Promise<GitRepoSummary[]> {
      if (provider === "github") {
        const rows = await ghFetch<
          Array<{ full_name: string; default_branch: string; private: boolean; html_url: string }>
        >(token, "/user/repos?sort=updated&per_page=30");
        return rows.map((r) => ({
          provider: "github",
          fullName: r.full_name,
          defaultBranch: r.default_branch,
          private: r.private,
          url: r.html_url,
        }));
      }
      const rows = await glFetch<
        Array<{
          path_with_namespace: string;
          default_branch: string | null;
          visibility: string;
          web_url: string;
        }>
      >(token, "/projects?membership=true&order_by=updated_at&per_page=30");
      return rows.map((r) => ({
        provider: "gitlab",
        fullName: r.path_with_namespace,
        defaultBranch: r.default_branch ?? "main",
        private: r.visibility !== "public",
        url: r.web_url,
      }));
    },

    async listOrgs(
      provider: GitProviderKind,
      token: string,
    ): Promise<Array<{ login: string; id?: number; name?: string }>> {
      if (provider === "github") {
        const rows = await ghFetch<Array<{ login: string; id: number; description?: string }>>(
          token,
          "/user/orgs?per_page=100",
        );
        return (rows ?? []).map((r) => ({ login: r.login, id: r.id }));
      }
      const rows = await glFetch<Array<{ id: number; full_path: string; name: string }>>(
        token,
        "/groups?min_access_level=30&per_page=100",
      );
      return (rows ?? []).map((r) => ({ login: r.full_path, id: r.id, name: r.name }));
    },

    async createRepo(
      provider: GitProviderKind,
      token: string,
      input: { name: string; isPrivate?: boolean; org?: string; namespaceId?: number },
    ): Promise<GitRepoSummary> {
      const isPrivate = input.isPrivate ?? true;
      if (provider === "github") {
        const org = input.org?.trim();
        const endpoint = org ? `/orgs/${encodeURIComponent(org)}/repos` : "/user/repos";
        const created = await ghFetch<{
          full_name: string;
          default_branch: string;
          private: boolean;
          html_url: string;
        }>(token, endpoint, {
          method: "POST",
          body: JSON.stringify({
            name: input.name,
            private: isPrivate,
            auto_init: true,
          }),
        });
        return {
          provider: "github",
          fullName: created.full_name,
          defaultBranch: created.default_branch ?? "main",
          private: created.private,
          url: created.html_url,
        };
      }
      const created = await glFetch<{
        path_with_namespace: string;
        default_branch: string | null;
        visibility: string;
        web_url: string;
      }>(token, "/projects", {
        method: "POST",
        body: JSON.stringify({
          name: input.name,
          visibility: isPrivate ? "private" : "public",
          initialize_with_readme: true,
          ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
        }),
      });
      return {
        provider: "gitlab",
        fullName: created.path_with_namespace,
        defaultBranch: created.default_branch ?? "main",
        private: created.visibility !== "public",
        url: created.web_url,
      };
    },

    async pushStackAndCi(
      provider: GitProviderKind,
      token: string,
      input: {
        repoFullName: string;
        branch?: string;
        stackName: string;
        graph: Graph;
        userFiles?: Files;
        runner?: string;
      },
    ): Promise<{ branch: string; commitSha: string; ciFilePath: string; filesWritten: number }> {
      const generated = projectFiles(input.graph, input.userFiles ?? {});
      if (provider === "github") {
        const [owner, repo] = input.repoFullName.split("/");
        if (!owner || !repo) throw new Error(`Invalid GitHub repo: ${input.repoFullName}`);
        const repoInfo = await ghFetch<{ default_branch: string }>(
          token,
          `/repos/${owner}/${repo}`,
        );
        const branch = input.branch ?? repoInfo.default_branch;
        const ciFilePath = ".github/workflows/ezzo-deploy.yml";
        const providers = providersForGraph(input.graph);
        const filesToWrite = [
          ...Object.entries(generated).map(([path, content]) => ({ path, content })),
          {
            path: ciFilePath,
            content: generateGitHubActionsYaml(input.stackName, {
              awsRegion: input.graph.app.region || "us-east-1",
              providers,
              ...(input.runner ? { runsOn: input.runner } : {}),
            }),
          },
        ];
        let lastSha = "";
        for (const f of filesToWrite) {
          let sha: string | undefined;
          try {
            const existing = await ghFetch<{ sha: string }>(
              token,
              `/repos/${owner}/${repo}/contents/${f.path}?ref=${encodeURIComponent(branch)}`,
            );
            sha = existing.sha;
          } catch {
            sha = undefined;
          }
          const res = await ghFetch<{ commit: { sha: string } }>(
            token,
            `/repos/${owner}/${repo}/contents/${f.path}`,
            {
              method: "PUT",
              body: JSON.stringify({
                message: `chore(ezzo): sync ${f.path}`,
                branch,
                content: toBase64Utf8(f.content),
                ...(sha ? { sha } : {}),
              }),
            },
          );
          lastSha = res.commit.sha;
        }
        return { branch, commitSha: lastSha, ciFilePath, filesWritten: filesToWrite.length };
      }

      const encodedProject = encodeURIComponent(input.repoFullName);
      const project = await glFetch<{ default_branch: string }>(
        token,
        `/projects/${encodedProject}`,
      );
      const branch = input.branch ?? project.default_branch ?? "main";
      const ciFilePath = ".gitlab-ci.yml";
      const providers = providersForGraph(input.graph);
      const filesToWrite = [
        ...Object.entries(generated).map(([path, content]) => ({ path, content })),
        {
          path: ciFilePath,
          content: generateGitLabCiYaml({
            stackName: input.stackName,
            awsRegion: input.graph.app.region || "eu-west-1",
            providers,
            ...(input.runner ? { runnerTag: input.runner } : {}),
          }),
        },
      ];
      const actions = await Promise.all(
        filesToWrite.map(async (f) => {
          let exists = true;
          try {
            await glFetch(
              token,
              `/projects/${encodedProject}/repository/files/${encodeURIComponent(f.path)}?ref=${encodeURIComponent(branch)}`,
            );
          } catch {
            exists = false;
          }
          return {
            action: exists ? "update" : "create",
            file_path: f.path,
            content: f.content,
          };
        }),
      );
      const commit = await glFetch<{ id: string }>(
        token,
        `/projects/${encodedProject}/repository/commits`,
        {
          method: "POST",
          body: JSON.stringify({
            branch,
            commit_message: `chore(ezzo): sync stack ${input.stackName} and GitLab CI`,
            actions,
          }),
        },
      );
      return { branch, commitSha: commit.id, ciFilePath, filesWritten: filesToWrite.length };
    },

    async triggerPipeline(
      provider: GitProviderKind,
      token: string,
      input: {
        repoFullName: string;
        ref: string;
        stage: string;
        action: "deploy" | "remove";
      },
    ): Promise<{ provider: GitProviderKind; triggered: true; url?: string; pipelineId?: number }> {
      if (provider === "github") {
        const [owner, repo] = input.repoFullName.split("/");
        if (!owner || !repo) throw new Error(`Invalid GitHub repo: ${input.repoFullName}`);
        await ghFetch(
          token,
          `/repos/${owner}/${repo}/actions/workflows/ezzo-deploy.yml/dispatches`,
          {
            method: "POST",
            body: JSON.stringify({
              ref: input.ref,
              inputs: { stage: input.stage, action: input.action },
            }),
          },
        );
        return {
          provider: "github",
          triggered: true,
          url: `https://github.com/${owner}/${repo}/actions/workflows/ezzo-deploy.yml`,
        };
      }

      const encodedProject = encodeURIComponent(input.repoFullName);
      const pipeline = await glFetch<{ id: number; web_url: string }>(
        token,
        `/projects/${encodedProject}/pipeline`,
        {
          method: "POST",
          body: JSON.stringify({
            ref: input.ref,
            variables: [
              { key: "STAGE", value: input.stage },
              { key: "ACTION", value: input.action },
            ],
          }),
        },
      );
      return {
        provider: "gitlab",
        triggered: true,
        pipelineId: pipeline.id,
        url: pipeline.web_url,
      };
    },

    async getRepoVariable(
      provider: GitProviderKind,
      token: string,
      input: { repoFullName: string; name: string },
    ): Promise<string | null> {
      if (provider === "github") {
        const [owner, repo] = input.repoFullName.split("/");
        if (!owner || !repo) throw new Error(`Invalid GitHub repo: ${input.repoFullName}`);
        try {
          const v = await ghFetch<{ value: string }>(
            token,
            `/repos/${owner}/${repo}/actions/variables/${encodeURIComponent(input.name)}`,
          );
          return v.value ?? null;
        } catch (err) {
          if (err instanceof Error && err.message.includes("(404)")) return null;
          throw err;
        }
      }

      const encodedProject = encodeURIComponent(input.repoFullName);
      try {
        const v = await glFetch<{ value: string }>(
          token,
          `/projects/${encodedProject}/variables/${encodeURIComponent(input.name)}`,
        );
        return v.value ?? null;
      } catch (err) {
        if (err instanceof Error && err.message.includes("(404)")) return null;
        throw err;
      }
    },

    async upsertRepoVariable(
      provider: GitProviderKind,
      token: string,
      input: { repoFullName: string; name: string; value: string },
    ): Promise<void> {
      if (provider === "github") {
        const [owner, repo] = input.repoFullName.split("/");
        if (!owner || !repo) throw new Error(`Invalid GitHub repo: ${input.repoFullName}`);
        const existing = await this.getRepoVariable("github", token, {
          repoFullName: input.repoFullName,
          name: input.name,
        });
        if (existing !== null) {
          await ghFetch(
            token,
            `/repos/${owner}/${repo}/actions/variables/${encodeURIComponent(input.name)}`,
            {
              method: "PATCH",
              body: JSON.stringify({ name: input.name, value: input.value }),
            },
          );
        } else {
          await ghFetch(token, `/repos/${owner}/${repo}/actions/variables`, {
            method: "POST",
            body: JSON.stringify({ name: input.name, value: input.value }),
          });
        }
        return;
      }

      const encodedProject = encodeURIComponent(input.repoFullName);
      const existing = await this.getRepoVariable("gitlab", token, {
        repoFullName: input.repoFullName,
        name: input.name,
      });
      if (existing !== null) {
        await glFetch(
          token,
          `/projects/${encodedProject}/variables/${encodeURIComponent(input.name)}`,
          {
            method: "PUT",
            body: JSON.stringify({ value: input.value }),
          },
        );
      } else {
        await glFetch(token, `/projects/${encodedProject}/variables`, {
          method: "POST",
          body: JSON.stringify({ key: input.name, value: input.value }),
        });
      }
    },

    /** Returns the repository's Libsodium public key for client-side sealed-box secret encryption (GitHub only). */
    async getGitHubSecretPublicKey(
      token: string,
      repoFullName: string,
    ): Promise<{ keyId: string; key: string }> {
      const [owner, repo] = repoFullName.split("/");
      if (!owner || !repo) throw new Error(`Invalid GitHub repo: ${repoFullName}`);
      const res = await ghFetch<{ key_id: string; key: string }>(
        token,
        `/repos/${owner}/${repo}/actions/secrets/public-key`,
      );
      return { keyId: res.key_id, key: res.key };
    },

    /** Checks whether a repository secret exists (metadata only — GitHub never returns secret values). */
    async hasRepoSecret(
      provider: GitProviderKind,
      token: string,
      input: { repoFullName: string; name: string },
    ): Promise<boolean> {
      if (provider === "github") {
        const [owner, repo] = input.repoFullName.split("/");
        if (!owner || !repo) return false;
        try {
          await ghFetch(
            token,
            `/repos/${owner}/${repo}/actions/secrets/${encodeURIComponent(input.name)}`,
          );
          return true;
        } catch (err) {
          if (err instanceof Error && err.message.includes("(404)")) return false;
          throw err;
        }
      }
      const existing = await this.getRepoVariable("gitlab", token, input);
      return existing !== null;
    },

    /**
     * Forwards a browser-encrypted NaCl sealed-box secret to GitHub Actions Secrets.
     * Ezzo servers only ever receive ciphertext encrypted to GitHub's repository public key.
     */
    async putGitHubEncryptedSecret(
      token: string,
      input: { repoFullName: string; name: string; encryptedValue: string; keyId: string },
    ): Promise<void> {
      const [owner, repo] = input.repoFullName.split("/");
      if (!owner || !repo) throw new Error(`Invalid GitHub repo: ${input.repoFullName}`);
      await ghFetch(
        token,
        `/repos/${owner}/${repo}/actions/secrets/${encodeURIComponent(input.name)}`,
        {
          method: "PUT",
          body: JSON.stringify({
            encrypted_value: input.encryptedValue,
            key_id: input.keyId,
          }),
        },
      );
    },

    /** Fetches the latest Ezzo SST deploy workflow/pipeline run status (and deployed URLs on success). */
    async getLatestWorkflowRun(
      provider: GitProviderKind,
      token: string,
      input: { repoFullName: string; branch?: string },
    ): Promise<{
      id: string;
      status: string;
      conclusion: string | null;
      url: string;
      updatedAt: string;
      action?: "deploy" | "remove";
      urls?: Array<{ label: string; url: string }>;
    } | null> {
      if (provider === "github") {
        const [owner, repo] = input.repoFullName.split("/");
        if (!owner || !repo) throw new Error(`Invalid GitHub repo: ${input.repoFullName}`);
        const qs = new URLSearchParams({ per_page: "1" });
        if (input.branch) qs.set("branch", input.branch);
        try {
          const res = await ghFetch<{
            workflow_runs?: Array<{
              id: number;
              status: string;
              conclusion: string | null;
              html_url: string;
              updated_at: string;
              display_title?: string;
            }>;
          }>(
            token,
            `/repos/${owner}/${repo}/actions/workflows/ezzo-deploy.yml/runs?${qs.toString()}`,
          );
          const run = res?.workflow_runs?.[0];
          if (!run) return null;
          let action: "deploy" | "remove" | undefined = /\bremove\b/i.test(run.display_title ?? "")
            ? "remove"
            : /\bdeploy\b/i.test(run.display_title ?? "")
              ? "deploy"
              : undefined;
          let urls: Array<{ label: string; url: string }> | undefined;
          if (run.status === "completed" && run.conclusion === "success") {
            try {
              const jobsRes = await ghFetch<{
                jobs?: Array<{ id: number; conclusion: string | null }>;
              }>(token, `/repos/${owner}/${repo}/actions/runs/${run.id}/jobs`);
              const okJob =
                jobsRes?.jobs?.find((j) => j.conclusion === "success") ?? jobsRes?.jobs?.[0];
              if (okJob) {
                const logRes = await fetcher(
                  `${ghApi}/repos/${owner}/${repo}/actions/jobs/${okJob.id}/logs`,
                  {
                    headers: {
                      accept: "application/vnd.github+json",
                      authorization: `Bearer ${token}`,
                      "x-github-api-version": "2022-11-28",
                      "user-agent": "ezzo-low-control-plane",
                    },
                  },
                );
                if (logRes.ok) {
                  const logText = await logRes.text();
                  // NOTE: Do NOT match raw `sst remove` because GitHub Actions echoes the
                  // `if [ "$ACTION" = "remove" ]; then bunx sst remove ...` script header on every deploy!
                  const isRemove =
                    /\bACTION:\s*remove\b/i.test(logText) ||
                    /✓\s+Removed\b/i.test(logText) ||
                    (action === "remove" && !/\bACTION:\s*deploy\b/i.test(logText));
                  if (isRemove) {
                    action = "remove";
                  } else {
                    action = "deploy";
                    const parsed = parseSstOutputUrls(logText);
                    if (parsed.length > 0) urls = parsed;
                  }
                }
              }
            } catch {
              // Best-effort URL/action extraction; never fail run status polling.
            }
          }
          return {
            id: String(run.id),
            status: run.status,
            conclusion: run.conclusion ?? null,
            url: run.html_url,
            updatedAt: run.updated_at,
            ...(action ? { action } : {}),
            ...(urls ? { urls } : {}),
          };
        } catch (err) {
          if (err instanceof Error && err.message.includes("(404)")) return null;
          throw err;
        }
      }

      const encodedProject = encodeURIComponent(input.repoFullName);
      const qs = new URLSearchParams({ per_page: "1" });
      if (input.branch) qs.set("ref", input.branch);
      try {
        const runs = await glFetch<
          Array<{ id: number; status: string; web_url: string; updated_at: string }>
        >(token, `/projects/${encodedProject}/pipelines?${qs.toString()}`);
        const run = runs?.[0];
        if (!run) return null;
        let urls: Array<{ label: string; url: string }> | undefined;
        if (run.status === "success") {
          try {
            const jobs = await glFetch<Array<{ id: number; status: string }>>(
              token,
              `/projects/${encodedProject}/pipelines/${run.id}/jobs`,
            );
            const okJob = jobs?.find((j) => j.status === "success") ?? jobs?.[0];
            if (okJob) {
              const traceRes = await fetcher(
                `${glApi}/projects/${encodedProject}/jobs/${okJob.id}/trace`,
                {
                  headers: {
                    authorization: `Bearer ${token}`,
                    "user-agent": "ezzo-low-control-plane",
                  },
                },
              );
              if (traceRes.ok) {
                const parsed = parseSstOutputUrls(await traceRes.text());
                if (parsed.length > 0) urls = parsed;
              }
            }
          } catch {
            // Best-effort URL extraction.
          }
        }
        return {
          id: String(run.id),
          status: run.status,
          conclusion:
            run.status === "success"
              ? "success"
              : run.status === "failed" || run.status === "canceled"
                ? run.status
                : null,
          url: run.web_url,
          updatedAt: run.updated_at,
          ...(urls ? { urls } : {}),
        };
      } catch (err) {
        if (err instanceof Error && err.message.includes("(404)")) return null;
        throw err;
      }
    },

    /** Fetches the trimmed error log tail from the latest failed deploy job so the AI assistant can diagnose & fix it. */
    async getLatestFailedRunLogs(
      provider: GitProviderKind,
      token: string,
      input: { repoFullName: string; branch?: string },
    ): Promise<{ runId?: string; runUrl?: string; jobName?: string; logs: string }> {
      const stripAnsiAndTrim = (raw: string): string => {
        // Strip ANSI escape sequences and trim to the last ~120 lines (max 8000 chars) around the failure.
        const ansi = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[a-zA-Z]`, "g");
        const clean = raw.replace(ansi, "").replace(/\r\n/g, "\n");
        const lines = clean.split("\n");
        const tail = lines.slice(-120).join("\n");
        return tail.length > 8000 ? tail.slice(-8000) : tail;
      };

      const latest = await this.getLatestWorkflowRun(provider, token, input);
      if (!latest) return { logs: "" };

      if (provider === "github") {
        const [owner, repo] = input.repoFullName.split("/");
        if (!owner || !repo) throw new Error(`Invalid GitHub repo: ${input.repoFullName}`);
        const jobsRes = await ghFetch<{
          jobs?: Array<{ id: number; name: string; conclusion: string | null }>;
        }>(token, `/repos/${owner}/${repo}/actions/runs/${encodeURIComponent(latest.id)}/jobs`);
        const failedJob =
          jobsRes?.jobs?.find((j) => j.conclusion === "failure") ?? jobsRes?.jobs?.[0];
        if (!failedJob) {
          return { runId: latest.id, runUrl: latest.url, logs: "" };
        }
        const logRes = await fetcher(
          `${ghApi}/repos/${owner}/${repo}/actions/jobs/${failedJob.id}/logs`,
          {
            headers: {
              accept: "application/vnd.github+json",
              authorization: `Bearer ${token}`,
              "x-github-api-version": "2022-11-28",
              "user-agent": "ezzo-low-control-plane",
            },
          },
        );
        if (!logRes.ok) {
          return { runId: latest.id, runUrl: latest.url, jobName: failedJob.name, logs: "" };
        }
        const rawText = await logRes.text();
        return {
          runId: latest.id,
          runUrl: latest.url,
          jobName: failedJob.name,
          logs: stripAnsiAndTrim(rawText),
        };
      }

      const encodedProject = encodeURIComponent(input.repoFullName);
      const jobs = await glFetch<Array<{ id: number; name: string; status: string }>>(
        token,
        `/projects/${encodedProject}/pipelines/${encodeURIComponent(latest.id)}/jobs`,
      );
      const failedJob = jobs?.find((j) => j.status === "failed") ?? jobs?.[0];
      if (!failedJob) {
        return { runId: latest.id, runUrl: latest.url, logs: "" };
      }
      const traceRes = await fetcher(
        `${glApi}/projects/${encodedProject}/jobs/${failedJob.id}/trace`,
        {
          headers: {
            authorization: `Bearer ${token}`,
            "user-agent": "ezzo-low-control-plane",
          },
        },
      );
      if (!traceRes.ok) {
        return { runId: latest.id, runUrl: latest.url, jobName: failedJob.name, logs: "" };
      }
      const rawText = await traceRes.text();
      return {
        runId: latest.id,
        runUrl: latest.url,
        jobName: failedJob.name,
        logs: stripAnsiAndTrim(rawText),
      };
    },
  };
}

export type UserGitClient = ReturnType<typeof createUserGitClient>;

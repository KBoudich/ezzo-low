import type { Preview24hEstimate, RateBundle } from "@ezzo-low/finops";
import type { Files, Graph } from "@ezzo-low/graph";
import type { StarterId } from "@ezzo-low/graph/templates";
import type { LogLevel, LogQueryResult } from "@ezzo-low/logs/types";

/** Mirrors the local server's answers. Kept here, not imported, so the browser bundle never touches server code. */
export type StackMeta = {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  previewPhase?: string;
};
export type Starter = StarterId;
export type StackContents = { meta: StackMeta; graph: Graph; code: string; userFiles: Files };
export type Saved = { graph: Graph; code: string; userFiles: Files };

/** A message as the server keeps it: the shape of the AI SDK's `UIMessage`. */
export type ChatPart =
  | { type: "text"; text: string }
  | { type: "data-list"; data: { items: string[] } }
  | { type: "data-steps"; data: { items: string[] } }
  /** An imported diagram's design report (see ImportReport["design"]), kept so it shows again after a reload. */
  /** A picture in the conversation (shrunk before it is kept). */
  | { type: "data-image"; data: { name: string; dataUrl: string } }
  | { type: "data-import"; data: { design: Record<string, unknown> } };
export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  parts: ChatPart[];
  metadata?: {
    at?: string;
    error?: boolean;
    focus?: string;
    plan?: string;
    usage?: { calls: number; input?: number; output?: number; finishReason?: string };
  };
};
export type ChatTurn = { request: string; summary: string[] };
export type Conversation = {
  id: string;
  title: string;
  messages: ChatMessage[];
  turns: ChatTurn[];
  /** The design session of an imported diagram, so the discussion about it can go on. Opaque to the server. */
  session?: Record<string, unknown>;
  revision: number;
  updatedAt: string;
};
export type ChatSummary = { id: string; title: string; updatedAt: string; messages: number };

export type SnapshotSummary = {
  id: string;
  label: string;
  messageId?: string;
  at: string;
  /** Set for a snapshot of one site's files only. */
  site?: string;
};

export type RunKind = "prepare" | "diff" | "deploy" | "remove" | "state";
export type RunStatus = "running" | "succeeded" | "failed" | "cancelled";
export type RunSummary = {
  id: string;
  stackId: string;
  kind: RunKind;
  status: RunStatus;
  startedAt: string;
  endedAt?: string;
  exitCode?: number;
  profile?: string;
};
export type Identity = { account: string; arn: string; userId: string };
export type DevView = {
  fetchedAt?: string;
  deployed: boolean;
  note?: string;
  resources: { type: string; name: string }[];
  urls: { label: string; url: string }[];
  drift?: {
    missingFromState: { name: string; type: string }[];
    unexpectedInState: { name: string; type: string }[];
  };
};

export type GithubStatus = {
  connected: boolean;
  source: "env" | "saved" | "test" | null;
  login: string | null;
  problem?: string;
  /** Cloud OAuth provider (`github` | `gitlab`) when connected via hosted workspace. */
  provider?: "github" | "gitlab";
  /** True when the user signed in with identity-only scopes and has not yet granted repo/workflow access. */
  needsRepoAuth?: boolean;
  missingScopes?: string[];
  requiredScopes?: string[];
};
export type AwsRoleStatus =
  | { state: "none" }
  | { state: "running"; step: string }
  | { state: "failed"; error: string }
  | { state: "done"; roleArn: string; account: string; stackName: string; at: string };
export type DeniedAction = { action: string; resource?: string; because?: string };
export type PreviewPhase =
  | "ready"
  | "starting"
  | "deploying"
  | "deployed"
  | "removing"
  | "removed"
  | "failed"
  | "unconfirmed";
export type PreviewInfo = {
  repo: { owner: string; name: string; defaultBranch: string };
  stage: string;
  phase: PreviewPhase;
  runUrl?: string;
  runStatus?: string;
  conclusion?: string | null;
  /** True when ezzo-low created the repository, so it can push to it and set up the AWS role for it. */
  createdByUs?: boolean;
  /** Optional custom CI runner label (`runs-on` on GitHub, `tags` on GitLab). */
  runner?: string;
  /** AWS actions the last failed run was refused, read from its log. */
  denied?: DeniedAction[];
  deployedAt?: string;
  expiresAt?: string;
};
export type PreviewState = {
  connected: boolean;
  preview: PreviewInfo | null;
  view: DevView | null;
  warnings: { name: string; kind: string; reason: string }[];
  previewCost?: Preview24hEstimate;
};

/** An answer from the server that was not a success. `status` 0 means the server could not be reached. */
export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

// The custom header is what the server requires for anything that changes state; see its guard.
const HEADERS = { "content-type": "application/json", "x-ezzo-low": "1" };

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { ...init, headers: { ...HEADERS, ...init.headers } });
  } catch {
    throw new ApiError("Could not reach the local server", 0);
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    // Our server always explains itself with a JSON `error`. A bare 5xx comes from the dev proxy when
    // the server is not there, which is the same situation as a refused connection.
    if (response.status >= 500 && !body.error)
      throw new ApiError("Could not reach the local server", 0);
    throw new ApiError(body.error ?? response.statusText, response.status);
  }
  return response.json() as Promise<T>;
}

const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });

export const api = {
  health: () => request<{ ok: boolean; stage: string; homeDir: string }>("/api/health"),
  pricing: (region: string, refresh = false) =>
    request<RateBundle>(`/api/pricing/${encodeURIComponent(region)}${refresh ? "?refresh=1" : ""}`),
  listStacks: () => request<{ stacks: StackMeta[] }>("/api/stacks").then((r) => r.stacks),
  createStack: (name: string, starter: Starter = "orders") =>
    request<{ stack: StackMeta }>("/api/stacks", post({ name, starter })).then((r) => r.stack),
  readStack: (id: string) => request<StackContents>(`/api/stacks/${id}`),
  saveStack: (id: string, saved: Saved) =>
    request<{ meta: StackMeta }>(`/api/stacks/${id}`, {
      method: "PUT",
      body: JSON.stringify(saved),
    }),
  deleteStack: (id: string, orphan = false) =>
    request<{ ok: boolean }>(`/api/stacks/${id}${orphan ? "?orphan=1" : ""}`, {
      method: "DELETE",
    }),

  profiles: () => request<{ cliAvailable: boolean; profiles: string[] }>("/api/aws/profiles"),
  identity: (profile: string) =>
    request<Identity>(`/api/aws/identity?profile=${encodeURIComponent(profile)}`),

  startRun: (id: string, body: { kind: RunKind; profile?: string; confirmAccountId?: string }) =>
    request<{ run: RunSummary }>(`/api/stacks/${id}/runs`, post(body)).then((r) => r.run),
  listRuns: (id: string) =>
    request<{ runs: RunSummary[] }>(`/api/stacks/${id}/runs`).then((r) => r.runs),
  cancelRun: (runId: string) =>
    request<{ cancelled: boolean }>(`/api/runs/${runId}/cancel`, post({})),
  github: () => request<GithubStatus>("/api/github"),
  connectGithub: (token: string) =>
    request<GithubStatus>("/api/github/token", {
      method: "PUT",
      body: JSON.stringify({ token }),
    }),
  disconnectGithub: () =>
    request<{ connected: boolean }>("/api/github/token", { method: "DELETE" }),
  createRepo: (
    id: string,
    name?: string,
    opts?: { org?: string; namespaceId?: number; runner?: string },
  ) =>
    request<{ preview: PreviewInfo; files: number }>(
      `/api/stacks/${id}/repo`,
      post({ name, ...opts }),
    ),
  pushRepo: (id: string, opts?: { runner?: string }) =>
    request<{ files: number }>(`/api/stacks/${id}/repo/push`, post(opts ?? {})),
  awsRole: (id: string) => request<AwsRoleStatus>(`/api/stacks/${id}/aws-role`),
  createAwsRole: (id: string, profile: string, confirmAccountId: string) =>
    request<AwsRoleStatus>(`/api/stacks/${id}/aws-role`, post({ profile, confirmAccountId })),
  preview: (id: string) => request<PreviewState>(`/api/stacks/${id}/preview`),
  linkPreview: (id: string, owner: string, name: string) =>
    request<{ preview: PreviewInfo }>(`/api/stacks/${id}/preview/repo`, {
      method: "PUT",
      body: JSON.stringify({ owner, name }),
    }),
  runPreview: (id: string, action: "deploy" | "remove") =>
    request<{ preview: PreviewInfo }>(`/api/stacks/${id}/preview`, post({ action })),
  listChats: (id: string) =>
    request<{ chats: ChatSummary[] }>(`/api/stacks/${id}/chats`).then((r) => r.chats),
  readChat: (id: string, chatId: string) =>
    request<Conversation>(`/api/stacks/${id}/chats/${chatId}`),
  saveChat: (
    id: string,
    chatId: string,
    body: {
      title: string;
      messages: ChatMessage[];
      turns: ChatTurn[];
      session?: Record<string, unknown>;
      revision: number;
    },
  ) =>
    request<{ revision: number; updatedAt: string }>(`/api/stacks/${id}/chats/${chatId}`, {
      method: "PUT",
      body: JSON.stringify(body),
      // Lets the last save finish when the page is closed. Browsers only allow it for bodies under 64 KB.
      keepalive: JSON.stringify(body).length < 60_000,
    }),
  deleteChat: (id: string, chatId: string) =>
    request<{ ok: boolean }>(`/api/stacks/${id}/chats/${chatId}`, { method: "DELETE" }),
  /** The stack's points to go back to; with `site` (its folder, `packages/web/`), that site's own instead. */
  listSnapshots: (id: string, site?: string) =>
    request<{ snapshots: SnapshotSummary[] }>(
      `/api/stacks/${id}/snapshots${site ? `?site=${encodeURIComponent(site)}` : ""}`,
    ).then((r) => r.snapshots),
  saveSnapshot: (id: string, body: Saved & { label: string; messageId?: string }) =>
    request<{ snapshot: SnapshotSummary }>(`/api/stacks/${id}/snapshots`, post(body)).then(
      (r) => r.snapshot,
    ),
  saveSiteSnapshot: (
    id: string,
    body: { label: string; messageId?: string; site: string; userFiles: Record<string, string> },
  ) =>
    request<{ snapshot: SnapshotSummary }>(`/api/stacks/${id}/snapshots`, post(body)).then(
      (r) => r.snapshot,
    ),
  readSnapshot: (id: string, snapshotId: string) =>
    request<Saved & SnapshotSummary>(`/api/stacks/${id}/snapshots/${snapshotId}`),
  readSiteSnapshot: (id: string, snapshotId: string) =>
    request<SnapshotSummary & { site: string; userFiles: Record<string, string> }>(
      `/api/stacks/${id}/snapshots/${snapshotId}`,
    ),
  previewLockfile: (packageJson: string) =>
    request<{ lockfile: string }>("/api/preview/lockfile", post({ packageJson })).then(
      (r) => r.lockfile,
    ),
  devView: (id: string) => request<DevView>(`/api/stacks/${id}/dev`),
  getLogs: (
    id: string,
    opts: {
      source?: "auto" | "local" | "cloudwatch" | "cloudflare";
      stage?: string;
      since?: string;
      component?: string;
      level?: LogLevel;
      q?: string;
      profile?: string;
      limit?: number;
      cloudflare?: { accountId?: string; apiToken?: string };
      aws?: {
        accessKeyId?: string;
        secretAccessKey?: string;
        sessionToken?: string;
        region?: string;
      };
    } = {},
  ) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(opts)) {
      if (v !== undefined && v !== "" && typeof v !== "object") qs.set(k, String(v));
    }
    if (opts.cloudflare?.accountId) qs.set("cfAccountId", opts.cloudflare.accountId);
    const headers: Record<string, string> = {};
    if (opts.cloudflare?.apiToken) headers["x-cloudflare-token"] = opts.cloudflare.apiToken;
    return request<LogQueryResult>(
      `/api/stacks/${encodeURIComponent(id)}/logs?${qs.toString()}`,
      Object.keys(headers).length ? { headers } : undefined,
    );
  },
  streamLogsUrl: (
    id: string,
    opts: {
      source?: "auto" | "local" | "cloudwatch" | "cloudflare";
      stage?: string;
      since?: string;
      component?: string;
      level?: LogLevel;
      q?: string;
      profile?: string;
    } = {},
  ) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(opts)) {
      if (v !== undefined && v !== "") qs.set(k, String(v));
    }
    return `/api/stacks/${encodeURIComponent(id)}/logs/stream?${qs.toString()}`;
  },
};

export type CloudAccessInfo = {
  provider?: "github" | "gitlab";
  awsRoleArn: string | null;
  awsAccountId: string | null;
  cloudflareAccountId: string | null;
  repoAwsRoleArn: string | null;
  repoCloudflareAccountId: string | null;
  repoHasCloudflareToken?: boolean;
  roleName: string;
  cfnTemplateUrl?: string;
  awsQuickCreateUrl?: string;
};

/** Events from a run's log stream. */
export type RunEvent =
  | { type: "backlog"; summary: RunSummary; lines: string[] }
  | { type: "line"; line: string }
  | { type: "done"; summary: RunSummary }
  | { type: "error"; message: string };

/** Follows a run's log until it ends. Returns a function that stops listening. */
export function watchRun(runId: string, onEvent: (event: RunEvent) => void): () => void {
  const source = new EventSource(`/api/runs/${runId}/events`);
  const parse = (event: Event): unknown => JSON.parse((event as MessageEvent<string>).data);
  source.addEventListener("backlog", (e) => {
    const { summary, lines } = parse(e) as { summary: RunSummary; lines: string[] };
    onEvent({ type: "backlog", summary, lines });
  });
  source.addEventListener("line", (e) => onEvent({ type: "line", line: parse(e) as string }));
  source.addEventListener("done", (e) => {
    source.close();
    onEvent({ type: "done", summary: parse(e) as RunSummary });
  });
  source.onerror = () => {
    // EventSource would retry forever; a dropped stream is reported once and the caller decides.
    source.close();
    onEvent({ type: "error", message: "Lost the connection to the log stream" });
  };
  return () => source.close();
}

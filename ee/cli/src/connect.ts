import { type FSWatcher, watch } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { connectProject, type ProjectConnection } from "@ezzo-low/collab/client";
import { LOCAL_ORIGIN, loadFiles, loadGraph, readFiles, readGraph } from "@ezzo-low/collab/doc";
import { Graph } from "@ezzo-low/graph";
import { projectFiles } from "@ezzo-low/sync";

const GRAPH_REL_PATH = "lowcode/app.graph.json";
const PROTECTED_SHARED_STAGES = new Set(["prod", "production", "staging", "stage"]);

export interface LocalDeployGuardOptions {
  controlPlaneUrl: string;
  stackId: string;
  stage: string;
  /** Local AWS account ID read from `aws sts get-caller-identity`. */
  callerAwsAccountId?: string;
  /** Local Cloudflare account ID read from `wrangler whoami`. */
  callerCloudflareAccountId?: string;
  headers?: Record<string, string>;
  fetchImpl?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

export type LocalDeployGuardResult =
  | {
      allowed: true;
      runId: string;
      release: (outcome?: "succeeded" | "failed" | "cancelled") => Promise<void>;
    }
  | { allowed: false; status: number; error: string };

/**
 * Verifies a developer's local laptop `sst dev` / `sst deploy` against the team's Control Plane:
 * 1. Blocks direct local deploys to shared `staging`/`prod` stages (must go through GitHub OIDC).
 * 2. Verifies `callerAwsAccountId` & `callerCloudflareAccountId` match the workspace's pinned accounts.
 * 3. Acquires the `(stackId, stage)` deploy lease and returns a `release()` handle.
 */
export async function verifyLocalDeployGuard(
  options: LocalDeployGuardOptions,
): Promise<LocalDeployGuardResult> {
  if (PROTECTED_SHARED_STAGES.has(options.stage.toLowerCase())) {
    return {
      allowed: false,
      status: 403,
      error: `Direct laptop deploys to shared stage "${options.stage}" are blocked. Use a personal stage (e.g. "dev-<yourname>") or deploy via GitHub Actions OIDC.`,
    };
  }

  const base = options.controlPlaneUrl.replace(/\/+$/, "");
  const fetcher = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  const runId = `local-${crypto.randomUUID().slice(0, 8)}`;

  const res = await fetcher(
    `${base}/rpc/stacks/${encodeURIComponent(options.stackId)}/deploys/acquire`,
    {
      method: "POST",
      headers: { "content-type": "application/json", ...options.headers },
      body: JSON.stringify({
        stage: options.stage,
        runId,
        ...(options.callerAwsAccountId ? { callerAwsAccountId: options.callerAwsAccountId } : {}),
        ...(options.callerCloudflareAccountId
          ? { callerCloudflareAccountId: options.callerCloudflareAccountId }
          : {}),
      }),
    },
  );

  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) {
    return {
      allowed: false,
      status: res.status,
      error: data.error ?? `Deploy guard rejected (${res.status})`,
    };
  }

  return {
    allowed: true,
    runId,
    release: async (outcome = "succeeded") => {
      await fetcher(`${base}/rpc/stacks/${encodeURIComponent(options.stackId)}/deploys/release`, {
        method: "POST",
        headers: { "content-type": "application/json", ...options.headers },
        body: JSON.stringify({ stage: options.stage, runId, outcome }),
      }).catch(() => {});
    },
  };
}

export interface ConnectLocalOptions {
  /** Local project root containing `lowcode/app.graph.json`. */
  projectDir: string;
  /** Ezzo Cloud Control Plane URL (e.g. `https://api.ezzo.dev`). */
  controlPlaneUrl: string;
  /** Optional Room edge URL (defaults to `controlPlaneUrl`). */
  roomBaseUrl?: string;
  stackId: string;
  branch?: string;
  /** Auth headers (e.g. `Authorization: Bearer <apiKey>` or `x-test-user`). */
  headers?: Record<string, string>;
  /** Optional pre-existing Room JWT (skips `/rpc/rooms/token` fetch when provided). */
  roomToken?: string;
  /** Whether to watch `lowcode/app.graph.json` for local editor saves (default: true). */
  watchDisk?: boolean;
  onLog?: (line: string) => void;
  fetchImpl?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

export interface LocalCloudBridge {
  readonly connection: ProjectConnection;
  pushFromDisk(): Promise<void>;
  writeToDisk(): Promise<void>;
  stop(): void;
}

/**
 * Bidirectional local-to-cloud bridge (`ezzo connect`):
 * Keeps a developer's local project directory (`lowcode/app.graph.json` + emitted SST files)
 * synchronized in real time with a team's `ProjectRoom` Yjs Durable Object so they can edit
 * in VS Code / Cursor and run local `sst dev` while collaborating live on the canvas.
 */
export async function connectLocalDirectory(
  options: ConnectLocalOptions,
): Promise<LocalCloudBridge> {
  const base = options.controlPlaneUrl.replace(/\/+$/, "");
  const roomUrl = (options.roomBaseUrl ?? base).replace(/\/+$/, "");
  const branch = options.branch ?? "main";
  const fetcher = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  const log = options.onLog ?? (() => {});

  let token = options.roomToken;
  let roomId = branch === "main" ? options.stackId : `${options.stackId}:${branch}`;

  if (token === undefined) {
    const res = await fetcher(`${base}/rpc/rooms/token`, {
      method: "POST",
      headers: { "content-type": "application/json", ...options.headers },
      body: JSON.stringify({ stackId: options.stackId, branch }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error ?? `Failed to acquire room token (${res.status})`);
    }
    const data = (await res.json()) as { token: string; roomId: string };
    token = data.token;
    roomId = data.roomId;
  }

  const connection = connectProject(roomUrl, roomId, {
    ...(token ? { token } : {}),
    presence: { name: "CLI (ezzo connect)" },
  });

  const graphFile = join(options.projectDir, GRAPH_REL_PATH);
  let writingFromRemote = false;

  const pushFromDisk = async (): Promise<void> => {
    if (writingFromRemote) return;
    try {
      const raw = await readFile(graphFile, "utf8");
      const parsed = Graph.parse(JSON.parse(raw));
      loadGraph(connection.doc, parsed, LOCAL_ORIGIN);
      loadFiles(connection.doc, projectFiles(parsed), LOCAL_ORIGIN);
      log(`[push] Synced ${GRAPH_REL_PATH} (${parsed.nodes.length} nodes) -> room ${roomId}`);
    } catch {
      // Ignore transient half-written JSON during editor saves
    }
  };

  const writeToDisk = async (): Promise<void> => {
    const g = readGraph(connection.doc);
    if (g.nodes.length === 0 && g.edges.length === 0) return;
    writingFromRemote = true;
    try {
      await mkdir(dirname(graphFile), { recursive: true });
      await writeFile(graphFile, `${JSON.stringify(g, null, 2)}\n`, "utf8");
      const files = readFiles(connection.doc);
      for (const [rel, contents] of Object.entries(files)) {
        if (rel.includes("..")) continue;
        const abs = join(options.projectDir, rel);
        await mkdir(dirname(abs), { recursive: true });
        await writeFile(abs, contents, "utf8");
      }
      log(`[pull] Wrote remote update (${g.nodes.length} nodes) -> ${options.projectDir}`);
    } finally {
      writingFromRemote = false;
    }
  };

  const onDocUpdate = (_update: Uint8Array, origin: unknown) => {
    if (origin === LOCAL_ORIGIN) return;
    void writeToDisk();
  };
  connection.doc.on("update", onDocUpdate);

  await connection.synced;
  await pushFromDisk();

  let watcher: FSWatcher | null = null;
  if (options.watchDisk !== false) {
    try {
      watcher = watch(dirname(graphFile), (_event, filename) => {
        if (filename === "app.graph.json") {
          void pushFromDisk();
        }
      });
    } catch {
      // Directory may not exist yet until first remote pull creates it
    }
  }

  return {
    connection,
    pushFromDisk,
    writeToDisk,
    stop() {
      watcher?.close();
      connection.doc.off("update", onDocUpdate);
      connection.disconnect();
    },
  };
}

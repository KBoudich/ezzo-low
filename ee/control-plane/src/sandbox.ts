import type { Files } from "@ezzo-low/graph";

export interface SandboxSessionInfo {
  sessionId: string;
  previewUrl: string;
  /** ISO timestamp when the container will be force-destroyed (hard 20-minute TTL). */
  expiresAt?: string;
}

export interface SandboxLogEntry {
  seq: number;
  text: string;
  isError: boolean;
}

export interface SandboxOrchestrator {
  start(input: {
    workspaceKey: string;
    files: Files;
    orgId?: string;
    userId?: string;
    stackId?: string;
  }): Promise<SandboxSessionInfo>;
  updateFiles(input: { sessionId: string; changed: Files; removed: string[] }): Promise<void>;
  heartbeat?(sessionId: string): Promise<{ remainingMs: number }>;
  getLogs?(
    sessionId: string,
    since?: number,
  ): Promise<{ status: string; seq: number; entries: SandboxLogEntry[] }>;
  stop(sessionId: string): Promise<void>;
}

/**
 * Minimal typed contract matching `@cloudflare/sandbox`'s stable `Sandbox` handle
 * (`writeFile`, `deleteFile`, `exec`, `startProcess`, `destroy`) so `ee/control-plane`
 * works cleanly with Cloudflare Containers without forcing a Docker build in unit tests.
 */
export interface CloudflareSandboxHandle {
  writeFile(path: string, content: string): Promise<unknown>;
  deleteFile(path: string): Promise<unknown>;
  exec(command: string): Promise<{ stdout: string; stderr: string; exitCode: number }>;
  startProcess(command: string): Promise<unknown>;
  destroy(): Promise<unknown>;
}

export interface CloudflareSandboxOrchestratorOptions {
  /** Resolves a `@cloudflare/sandbox` handle for a given `sessionId` (`getSandbox(env.SANDBOX, sessionId)`). */
  getSandboxHandle: (sessionId: string) => CloudflareSandboxHandle;
  /** Wildcard preview base domain (e.g. `preview.ezzo.dev` -> `https://<sessionId>.preview.ezzo.dev`). */
  previewDomain: string;
  /** Dev server port inside the container (default: `4321`). */
  port?: number;
}

function safeWorkspacePath(relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized || normalized.includes("..")) {
    throw new Error(`Invalid sandbox file path: ${relativePath}`);
  }
  return `/workspace/${normalized}`;
}

/**
 * Cloudflare Containers (`@cloudflare/sandbox`) orchestrator for paid SSR previews
 * (Astro, Next.js, React Router, TanStack Start).
 *
 * Security invariant: zero live cloud secrets or API keys are ever injected into the container;
 * only the user's frontend files and non-secret dev server flags live inside `/workspace`.
 */
export function createCloudflareSandboxOrchestrator(
  options: CloudflareSandboxOrchestratorOptions,
): SandboxOrchestrator {
  const port = options.port ?? 4321;
  const domain = options.previewDomain.replace(/^https?:\/\//, "").replace(/\/+$/, "");

  return {
    async start({ workspaceKey, files }) {
      const slug = workspaceKey
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 24);
      const suffix = crypto.randomUUID().slice(0, 8);
      const sessionId = `sbx-${slug || "app"}-${suffix}`;
      const handle = options.getSandboxHandle(sessionId);

      for (const [relPath, contents] of Object.entries(files)) {
        await handle.writeFile(safeWorkspacePath(relPath), contents);
      }

      if ("package.json" in files) {
        const install = await handle.exec("cd /workspace && npm install --no-audit --no-fund");
        if (install.exitCode !== 0) {
          throw new Error(`Sandbox npm install failed: ${install.stderr || install.stdout}`);
        }
      }

      await handle.startProcess(`cd /workspace && npm run dev -- --host 0.0.0.0 --port ${port}`);
      return {
        sessionId,
        previewUrl: `https://${sessionId}.${domain}`,
      };
    },

    async updateFiles({ sessionId, changed, removed }) {
      const handle = options.getSandboxHandle(sessionId);
      for (const [relPath, contents] of Object.entries(changed)) {
        await handle.writeFile(safeWorkspacePath(relPath), contents);
      }
      for (const relPath of removed) {
        await handle.deleteFile(safeWorkspacePath(relPath));
      }
    },

    async stop(sessionId) {
      const handle = options.getSandboxHandle(sessionId);
      await handle.destroy();
    },
  };
}

export interface ContainerSandboxOrchestratorOptions {
  /** Cloudflare `PreviewSandbox` Container Durable Object namespace binding. */
  namespace: DurableObjectNamespace;
  /** Public base URL of the Control Plane Worker (e.g. `https://low-staging-api.ezzo.app`). */
  controlPlaneBaseUrl: string;
}

/**
 * Production Cloudflare Containers (`PreviewSandbox`) orchestrator with built-in abuse guardrails:
 * - Auth-gated preview URLs (`/rpc/sandboxes/:sessionId/preview/`), never public unauthenticated hosting
 * - 3-minute idle auto-sleep (`sleepAfter = "3m"`)
 * - Hard 20-minute max TTL enforced inside the Durable Object via scheduled `forceExpire`
 */
export function createContainerSandboxOrchestrator(
  options: ContainerSandboxOrchestratorOptions,
): SandboxOrchestrator {
  const base = options.controlPlaneBaseUrl.replace(/\/+$/, "");

  const stubFor = (sessionId: string) =>
    options.namespace.get(options.namespace.idFromName(sessionId));

  async function deterministicSessionId(userId: string, workspaceKey: string): Promise<string> {
    const slug = workspaceKey
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 20);
    const data = new TextEncoder().encode(`${userId}:${workspaceKey}`);
    const digest = await crypto.subtle.digest("SHA-256", data);
    const hash = Array.from(new Uint8Array(digest))
      .slice(0, 6)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    return `sbx-${slug || "app"}-${hash}`;
  }

  return {
    async start({ workspaceKey, files, orgId, userId, stackId }) {
      const sessionId = userId
        ? await deterministicSessionId(userId, workspaceKey)
        : `sbx-${
            workspaceKey
              .toLowerCase()
              .replace(/[^a-z0-9-]+/g, "-")
              .replace(/^-|-$/g, "")
              .slice(0, 24) || "app"
          }-${crypto.randomUUID().slice(0, 8)}`;

      const res = await stubFor(sessionId).fetch("https://sandbox.internal/_do/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sessionId,
          orgId: orgId ?? "",
          userId: userId ?? "",
          stackId: stackId ?? workspaceKey.split(":")[0] ?? "",
          files,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `Preview container failed to start (${res.status})`);
      }
      const data = (await res.json()) as { meta?: { expiresAt?: number } };
      return {
        sessionId,
        previewUrl: `${base}/rpc/sandboxes/${encodeURIComponent(sessionId)}/preview/`,
        ...(data.meta?.expiresAt ? { expiresAt: new Date(data.meta.expiresAt).toISOString() } : {}),
      };
    },

    async updateFiles({ sessionId, changed, removed }) {
      const res = await stubFor(sessionId).fetch("https://sandbox.internal/_do/files", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ changed, removed }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `Preview container file update failed (${res.status})`);
      }
    },

    async heartbeat(sessionId) {
      const res = await stubFor(sessionId).fetch("https://sandbox.internal/_do/heartbeat", {
        method: "POST",
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `Preview session expired (${res.status})`);
      }
      return (await res.json()) as { remainingMs: number };
    },

    async getLogs(sessionId, since = 0) {
      const res = await stubFor(sessionId).fetch(
        `https://sandbox.internal/_do/logs?since=${encodeURIComponent(String(since))}`,
      );
      if (!res.ok) return { status: "idle", seq: since, entries: [] };
      return (await res.json()) as { status: string; seq: number; entries: SandboxLogEntry[] };
    },

    async stop(sessionId) {
      await stubFor(sessionId)
        .fetch("https://sandbox.internal/_do/stop", { method: "DELETE" })
        .catch(() => {});
    },
  };
}

import type { Files } from "@ezzo-low/graph";

export interface SandboxSessionInfo {
  sessionId: string;
  previewUrl: string;
}

export interface SandboxOrchestrator {
  start(input: { workspaceKey: string; files: Files }): Promise<SandboxSessionInfo>;
  updateFiles(input: { sessionId: string; changed: Files; removed: string[] }): Promise<void>;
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

import type { Files } from "@ezzo-low/graph";
import type { PreviewRuntime } from "@ezzo-low/preview";

export interface RemoteSandboxOptions {
  /** Base URL of the Cloudflare Containers (`@cloudflare/sandbox`) preview orchestrator API. */
  apiBaseUrl: string;
  /** Stack or proposal identifier used to scope the ephemeral sandbox container. */
  workspaceKey: string;
  /** Optional bearer token / auth header supplier. */
  getAuthHeaders?: () => Promise<Record<string, string>> | Record<string, string>;
  /** Custom fetch implementation (useful for tests). */
  fetchImpl?: typeof fetch;
}

interface SandboxSession {
  sessionId: string;
  previewUrl: string;
}

/**
 * Commercial-safe `PreviewRuntime` for paid SSR starters (Astro, Next.js, React Router,
 * TanStack Start) backed by Cloudflare Containers (`@cloudflare/sandbox`), avoiding
 * StackBlitz `@webcontainer/api` commercial licensing while giving reviewers shareable preview URLs.
 */
export class RemoteSandboxRuntime implements PreviewRuntime {
  readonly name = "cloudflare-sandbox";
  private session: SandboxSession | null = null;
  private frame: HTMLIFrameElement | null = null;

  constructor(private readonly options: RemoteSandboxOptions) {}

  get previewUrl(): string | null {
    return this.session?.previewUrl ?? null;
  }

  private get fetcher(): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
    return this.options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  }

  private async headers(): Promise<Record<string, string>> {
    const extra = this.options.getAuthHeaders ? await this.options.getAuthHeaders() : {};
    return { "content-type": "application/json", ...extra };
  }

  async start(files: Files, frame: HTMLIFrameElement, log: (line: string) => void): Promise<void> {
    this.frame = frame;
    log("Booting remote Cloudflare Sandbox preview container…");
    const res = await this.fetcher(
      `${this.options.apiBaseUrl.replace(/\/+$/, "")}/rpc/sandboxes/start`,
      {
        method: "POST",
        credentials: "include",
        headers: await this.headers(),
        body: JSON.stringify({ workspaceKey: this.options.workspaceKey, files }),
      },
    );
    if (!res.ok) {
      throw new Error(`Remote sandbox failed to start (${res.status})`);
    }
    const data = (await res.json()) as SandboxSession;
    this.session = data;
    frame.src = data.previewUrl;
    log(`Preview live at ${data.previewUrl}`);
  }

  async update(changed: Files, removed: string[] = []): Promise<void> {
    if (!this.session) throw new Error("Remote sandbox is not running");
    const res = await this.fetcher(
      `${this.options.apiBaseUrl.replace(/\/+$/, "")}/rpc/sandboxes/${encodeURIComponent(this.session.sessionId)}/files`,
      {
        method: "PATCH",
        credentials: "include",
        headers: await this.headers(),
        body: JSON.stringify({ changed, removed }),
      },
    );
    if (!res.ok) {
      throw new Error(`Remote sandbox update failed (${res.status})`);
    }
  }

  async stop(): Promise<void> {
    const active = this.session;
    this.session = null;
    if (this.frame) {
      this.frame.src = "about:blank";
      this.frame = null;
    }
    if (!active) return;
    await this.fetcher(
      `${this.options.apiBaseUrl.replace(/\/+$/, "")}/rpc/sandboxes/${encodeURIComponent(active.sessionId)}`,
      {
        method: "DELETE",
        headers: await this.headers(),
      },
    ).catch(() => {});
  }
}

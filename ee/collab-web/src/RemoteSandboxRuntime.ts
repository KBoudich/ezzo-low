import type { Files } from "@ezzo-low/graph";
import type { PreviewRuntime } from "@ezzo-low/preview";

export interface RemoteSandboxOptions {
  /** Base URL of the Cloudflare Containers preview orchestrator API. */
  apiBaseUrl: string;
  /** Stack + site identifier (`<stackId>:<siteName>`) used to scope the ephemeral sandbox container. */
  workspaceKey: string;
  /** Optional bearer token / auth header supplier. */
  getAuthHeaders?: () => Promise<Record<string, string>> | Record<string, string>;
  /** Custom fetch implementation (useful for tests). */
  fetchImpl?: typeof fetch;
  /** Heartbeat interval in ms while the tab is visible (default: 60s). */
  heartbeatIntervalMs?: number;
}

interface SandboxSession {
  sessionId: string;
  previewUrl: string;
  expiresAt?: string;
}

/**
 * Commercial-safe `PreviewRuntime` for paid SSR starters (Astro, Next.js, React Router,
 * TanStack Start) backed by Cloudflare Containers (`PreviewSandbox`), with:
 * - Auth-gated preview proxy URLs (cannot be abused as public hosting)
 * - Visible-tab-only heartbeat (lets idle containers auto-sleep in 3 min)
 * - Automatic `pagehide` teardown (`DELETE` with `keepalive: true`)
 * - Hard 20-minute max TTL enforced server-side
 */
export class RemoteSandboxRuntime implements PreviewRuntime {
  readonly name = "cloudflare-sandbox";
  private session: SandboxSession | null = null;
  private frame: HTMLIFrameElement | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private logTimer: ReturnType<typeof setInterval> | null = null;
  private logSeq = 0;
  private pageHideHandler: (() => void) | null = null;
  private activityHandler: (() => void) | null = null;
  private lastActivityAt = Date.now();
  /** Pause heartbeat & log polling after 2 min of no user input so visible idle tabs auto-sleep at 3 min ($0). */
  private readonly idlePauseMs = 2 * 60 * 1000;

  constructor(private readonly options: RemoteSandboxOptions) {}

  get previewUrl(): string | null {
    return this.session?.previewUrl ?? null;
  }

  private get baseUrl(): string {
    return this.options.apiBaseUrl.replace(/\/+$/, "");
  }

  private get fetcher(): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
    return this.options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  }

  private async headers(): Promise<Record<string, string>> {
    const extra = this.options.getAuthHeaders ? await this.options.getAuthHeaders() : {};
    return { "content-type": "application/json", ...extra };
  }

  private clearLifecycle(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.logTimer !== null) {
      clearInterval(this.logTimer);
      this.logTimer = null;
    }
    if (this.pageHideHandler && typeof window !== "undefined") {
      window.removeEventListener("pagehide", this.pageHideHandler);
      this.pageHideHandler = null;
    }
    if (this.activityHandler && typeof window !== "undefined") {
      window.removeEventListener("pointerdown", this.activityHandler);
      window.removeEventListener("keydown", this.activityHandler);
      window.removeEventListener("wheel", this.activityHandler);
      this.activityHandler = null;
    }
  }

  private markExpired(log: (line: string) => void): void {
    if (!this.session) return;
    this.session = null;
    this.clearLifecycle();
    log(
      "preview expired: Preview session reached the 20-minute limit. Click Restart or make an edit to boot a fresh container.",
    );
  }

  private isIdle(): boolean {
    return Date.now() - this.lastActivityAt > this.idlePauseMs;
  }

  private lastFiles: Files = {};
  private lastLog: (line: string) => void = () => {};

  async start(files: Files, frame: HTMLIFrameElement, log: (line: string) => void): Promise<void> {
    this.clearLifecycle();
    this.frame = frame;
    this.lastFiles = { ...files };
    this.lastLog = log;
    this.lastActivityAt = Date.now();
    log("Booting ephemeral Cloudflare Container preview (20 min max, 3 min idle sleep)…");
    const res = await this.fetcher(`${this.baseUrl}/rpc/sandboxes/start`, {
      method: "POST",
      credentials: "include",
      headers: await this.headers(),
      body: JSON.stringify({ workspaceKey: this.options.workspaceKey, files }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error ?? `Remote sandbox failed to start (${res.status})`);
    }
    const data = (await res.json()) as SandboxSession;
    this.session = data;
    frame.src = data.previewUrl;
    log(`Preview live (auth-gated) at ${data.previewUrl}`);

    // Track user activity so an unattended visible tab pauses polling after 2 min and auto-sleeps at 3 min ($0)
    if (typeof window !== "undefined") {
      const touch = () => {
        this.lastActivityAt = Date.now();
      };
      this.activityHandler = touch;
      window.addEventListener("pointerdown", touch, { passive: true });
      window.addEventListener("keydown", touch, { passive: true });
      window.addEventListener("wheel", touch, { passive: true });
    }

    // Send heartbeat only while tab is visible AND recently active so idle containers auto-sleep in 3m ($0 idle)
    const interval = this.options.heartbeatIntervalMs ?? 60_000;
    this.heartbeatTimer = setInterval(() => {
      if (!this.session || this.isIdle()) return;
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      const sid = this.session.sessionId;
      void this.headers()
        .then((hdrs) =>
          this.fetcher(`${this.baseUrl}/rpc/sandboxes/${encodeURIComponent(sid)}/heartbeat`, {
            method: "POST",
            credentials: "include",
            headers: hdrs,
          }),
        )
        .then((r) => {
          if (r.status === 410) {
            this.markExpired(log);
          }
        })
        .catch(() => {});
    }, interval);

    // Poll container stdout/stderr logs every 3s while visible & active so Workbench Console & auto-heal see real SSR errors
    this.logSeq = 0;
    this.logTimer = setInterval(() => {
      if (!this.session || this.isIdle()) return;
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      const sid = this.session.sessionId;
      void this.headers()
        .then((hdrs) =>
          this.fetcher(
            `${this.baseUrl}/rpc/sandboxes/${encodeURIComponent(sid)}/logs?since=${this.logSeq}`,
            {
              method: "GET",
              credentials: "include",
              headers: hdrs,
            },
          ),
        )
        .then(async (r) => {
          if (r.status === 410) {
            this.markExpired(log);
            return;
          }
          if (!r.ok) return;
          const data = (await r.json()) as {
            seq?: number;
            entries?: Array<{ seq: number; text: string; isError: boolean }>;
          };
          if (typeof data.seq === "number" && data.seq > this.logSeq) {
            this.logSeq = data.seq;
          }
          for (const entry of data.entries ?? []) {
            log(entry.isError ? `error in preview: ${entry.text}` : entry.text);
          }
        })
        .catch(() => {});
    }, 3_000);

    // Best-effort teardown when the user closes or refreshes the tab
    if (typeof window !== "undefined") {
      const onHide = () => {
        const active = this.session;
        if (!active) return;
        void globalThis
          .fetch(`${this.baseUrl}/rpc/sandboxes/${encodeURIComponent(active.sessionId)}`, {
            method: "DELETE",
            credentials: "include",
            keepalive: true,
          })
          .catch(() => {});
      };
      this.pageHideHandler = onHide;
      window.addEventListener("pagehide", onHide);
    }
  }

  async update(changed: Files, removed: string[] = []): Promise<void> {
    this.lastActivityAt = Date.now();
    this.lastFiles = { ...this.lastFiles, ...changed };
    for (const p of removed) delete this.lastFiles[p];

    // If the container hit its 20-min TTL while the AI was generating, seamlessly boot a fresh one!
    if (!this.session) {
      if (this.frame) {
        await this.start(this.lastFiles, this.frame, this.lastLog);
        return;
      }
      throw new Error("Remote sandbox is not running");
    }
    const res = await this.fetcher(
      `${this.baseUrl}/rpc/sandboxes/${encodeURIComponent(this.session.sessionId)}/files`,
      {
        method: "PATCH",
        credentials: "include",
        headers: await this.headers(),
        body: JSON.stringify({ changed, removed }),
      },
    );
    if ((res.status === 410 || res.status === 404) && this.frame) {
      this.session = null;
      await this.start(this.lastFiles, this.frame, this.lastLog);
      return;
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error ?? `Remote sandbox update failed (${res.status})`);
    }
    // Reload the cross-origin preview iframe cleanly after file sync (Vite HMR WebSocket is not
    // proxied over HTTP, so bumping a cache-buster guarantees the user sees every vibe edit live).
    if (this.frame && this.session) {
      const previewUrl = this.session.previewUrl;
      const targetFrame = this.frame;
      const delayMs = "package.json" in changed ? 1800 : 450;
      setTimeout(() => {
        if (this.frame !== targetFrame || !this.session) return;
        const sep = previewUrl.includes("?") ? "&" : "?";
        targetFrame.src = `${previewUrl}${sep}_r=${Date.now()}`;
      }, delayMs);
    }
  }

  async stop(options?: { destroy?: boolean }): Promise<void> {
    this.clearLifecycle();
    const active = this.session;
    this.session = null;
    if (this.frame) {
      this.frame.src = "about:blank";
      this.frame = null;
    }
    // Keep the container warm when navigating Canvas <-> Workbench so returning within 3m is instant.
    // Idle auto-sleep (3m), hard 20m TTL, and tab-close (`pagehide`) still enforce strict teardown.
    if (!active || !options?.destroy) return;
    await this.fetcher(`${this.baseUrl}/rpc/sandboxes/${encodeURIComponent(active.sessionId)}`, {
      method: "DELETE",
      credentials: "include",
      headers: await this.headers(),
    }).catch(() => {});
  }
}

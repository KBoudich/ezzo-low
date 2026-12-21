import { Container } from "@cloudflare/containers";

/** Hard maximum lifetime for any preview container (20 minutes) — cannot be bypassed by keep-alive pings. */
export const MAX_SANDBOX_TTL_MS = 20 * 60 * 1000;

export interface PreviewSandboxMeta {
  sessionId: string;
  orgId: string;
  userId: string;
  stackId: string;
  startedAt: number;
  expiresAt: number;
}

/**
 * Cloudflare Container Durable Object for ephemeral SSR previews (Astro, Next.js, Remix, SvelteKit).
 *
 * Cost & abuse guardrails enforced inside the DO:
 * - `sleepAfter = "3m"`: auto-sleeps after 3 minutes of inactivity ($0 when idle).
 * - Hard 20-minute max TTL via `this.schedule(..., "forceExpire")`: force-destroys even if kept active.
 * - Auth-gated: stores `{ orgId, userId, stackId }` so the Worker only proxies requests from org members.
 */
export class PreviewSandbox extends Container {
  declare protected readonly ctx: DurableObjectState;
  override defaultPort = 4320;
  override sleepAfter = "3m";

  async forceExpire(): Promise<void> {
    await this.ctx.storage.delete("meta");
    try {
      await this.destroy();
    } catch {
      // Container may already be stopped/asleep
    }
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // Internal DO metadata read (used by Worker to verify org membership before proxying)
    if (url.pathname === "/_do/meta" && request.method === "GET") {
      const meta = await this.ctx.storage.get<PreviewSandboxMeta>("meta");
      if (!meta) return Response.json({ active: false }, { status: 404 });
      if (Date.now() >= meta.expiresAt) {
        await this.forceExpire();
        return Response.json({ active: false, expired: true }, { status: 410 });
      }
      return Response.json({ active: true, meta });
    }

    // Internal DO start: record ownership + hard 20-minute TTL alarm, then boot container agent
    if (url.pathname === "/_do/start" && request.method === "POST") {
      const body = (await request.json()) as {
        sessionId: string;
        orgId: string;
        userId: string;
        stackId: string;
        files: Record<string, string>;
      };
      const now = Date.now();
      const existing = await this.ctx.storage.get<PreviewSandboxMeta>("meta");
      const isWarmValid = existing && existing.userId === body.userId && now < existing.expiresAt;
      const meta: PreviewSandboxMeta = isWarmValid
        ? existing
        : {
            sessionId: body.sessionId,
            orgId: body.orgId,
            userId: body.userId,
            stackId: body.stackId,
            startedAt: now,
            expiresAt: now + MAX_SANDBOX_TTL_MS,
          };
      if (!isWarmValid) {
        await this.ctx.storage.put("meta", meta);
        await this.schedule(Math.ceil(MAX_SANDBOX_TTL_MS / 1000), "forceExpire");
      }

      const res = await this.containerFetch("http://container/_ezzo/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ files: body.files }),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        return Response.json({ error: text || "Sandbox failed to start" }, { status: 500 });
      }
      return Response.json({ ok: true, meta });
    }

    // Internal DO file sync (checks hard TTL)
    if (url.pathname === "/_do/files" && request.method === "PATCH") {
      const meta = await this.ctx.storage.get<PreviewSandboxMeta>("meta");
      if (!meta || Date.now() >= meta.expiresAt) {
        await this.forceExpire();
        return Response.json({ error: "Preview session expired (20 min limit)" }, { status: 410 });
      }
      return this.containerFetch("http://container/_ezzo/files", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: await request.text(),
      });
    }

    // Internal DO heartbeat (only extends idle sleep, NEVER extends hard 20-min TTL)
    if (url.pathname === "/_do/heartbeat" && request.method === "POST") {
      const meta = await this.ctx.storage.get<PreviewSandboxMeta>("meta");
      if (!meta || Date.now() >= meta.expiresAt) {
        await this.forceExpire();
        return Response.json({ error: "Preview session expired (20 min limit)" }, { status: 410 });
      }
      return Response.json({
        ok: true,
        remainingMs: Math.max(0, meta.expiresAt - Date.now()),
      });
    }

    // Internal DO logs poll (returns container stdout/stderr + error flags for Workbench Console & auto-heal)
    if (url.pathname === "/_do/logs" && request.method === "GET") {
      const meta = await this.ctx.storage.get<PreviewSandboxMeta>("meta");
      if (!meta || Date.now() >= meta.expiresAt) {
        return Response.json({ status: "expired", seq: 0, entries: [] }, { status: 410 });
      }
      const since = url.searchParams.get("since") ?? "0";
      try {
        return await this.containerFetch(
          `http://container/_ezzo/logs?since=${encodeURIComponent(since)}`,
        );
      } catch {
        return Response.json({ status: "starting", seq: Number(since) || 0, entries: [] });
      }
    }

    // Internal DO explicit stop
    if (url.pathname === "/_do/stop" && request.method === "DELETE") {
      const meta = await this.ctx.storage.get<PreviewSandboxMeta>("meta");
      const durationMs = meta ? Math.max(0, Date.now() - meta.startedAt) : 0;
      await this.forceExpire();
      return Response.json({ ok: true, durationMs });
    }

    // Auth-gated preview traffic (Worker already verified session + org membership)
    if (url.pathname.startsWith("/_ezzo/")) {
      return new Response("Forbidden", { status: 403 });
    }
    const meta = await this.ctx.storage.get<PreviewSandboxMeta>("meta");
    if (!meta || Date.now() >= meta.expiresAt) {
      await this.forceExpire();
      return new Response(
        "<!doctype html><html><body style='background:#111;color:#eee;font:14px system-ui;display:grid;place-items:center;min-height:100vh'><div><strong>Preview session expired</strong><p>Previews automatically stop after 20 minutes. Click <b>Start</b> in the Workbench to launch a fresh preview.</p></div></body></html>",
        { status: 410, headers: { "content-type": "text/html; charset=utf-8" } },
      );
    }

    return this.containerFetch(request);
  }
}

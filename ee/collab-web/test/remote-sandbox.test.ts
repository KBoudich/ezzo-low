import { describe, expect, test } from "bun:test";
import { RemoteSandboxRuntime } from "../src/RemoteSandboxRuntime";

describe("RemoteSandboxRuntime (Cloudflare Containers SSR preview adapter)", () => {
  test("starts sandbox, sets iframe src, syncs incremental file updates, and cleans up on stop", async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });
      if (url.endsWith("/rpc/sandboxes/start")) {
        return Response.json({
          sessionId: "sbx_42",
          previewUrl: "https://sbx-42.preview.ezzo.dev",
        });
      }
      return Response.json({ ok: true });
    }) as unknown as typeof fetch;

    const frame = { src: "" } as HTMLIFrameElement;
    const logs: string[] = [];
    const runtime = new RemoteSandboxRuntime({
      apiBaseUrl: "https://api.ezzo.dev",
      workspaceKey: "stack_1:proposal:p_7",
      fetchImpl: mockFetch,
    });

    await runtime.start({ "src/index.astro": "<h1>Hi</h1>" }, frame, (l) => logs.push(l));
    expect(frame.src).toBe("https://sbx-42.preview.ezzo.dev");
    expect(runtime.previewUrl).toBe("https://sbx-42.preview.ezzo.dev");
    expect(logs.some((l) => l.includes("https://sbx-42.preview.ezzo.dev"))).toBe(true);

    await runtime.update({ "src/index.astro": "<h1>Updated</h1>" }, ["src/old.ts"]);
    expect(calls[1]).toEqual({
      url: "https://api.ezzo.dev/rpc/sandboxes/sbx_42/files",
      method: "PATCH",
      body: { changed: { "src/index.astro": "<h1>Updated</h1>" }, removed: ["src/old.ts"] },
    });

    // Soft stop (leaving Workbench -> Canvas) detaches iframe while keeping container warm for 3m idle window
    await runtime.stop();
    expect(frame.src).toBe("about:blank");
    expect(runtime.previewUrl).toBeNull();
    expect(calls.length).toBe(2);

    // Explicit destroy sends DELETE teardown
    await runtime.start({ "src/index.astro": "<h1>Hi</h1>" }, frame, (l) => logs.push(l));
    await runtime.stop({ destroy: true });
    expect(calls[calls.length - 1]?.method).toBe("DELETE");
  });
});

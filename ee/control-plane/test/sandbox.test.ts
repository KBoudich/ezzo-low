import { describe, expect, test } from "bun:test";
import { generateRoomSigningKeyPair } from "@ezzo-low/collab/auth";
import { sample } from "@ezzo-low/graph/sample";
import { createControlPlaneApp, type RoomBroadcaster } from "../src/app";
import { type CloudflareSandboxHandle, createCloudflareSandboxOrchestrator } from "../src/sandbox";
import { MemoryControlPlaneStore } from "../src/store";

describe("P2 #6: Cloudflare Containers SSR Preview Sandboxes (/rpc/sandboxes/*)", () => {
  test("orchestrates file writes, npm install, dev server boot, incremental updates, path traversal rejection, and destroy", async () => {
    const ops: string[] = [];
    const mockHandle: CloudflareSandboxHandle = {
      async writeFile(path) {
        ops.push(`write:${path}`);
      },
      async deleteFile(path) {
        ops.push(`delete:${path}`);
      },
      async exec(cmd) {
        ops.push(`exec:${cmd}`);
        return { stdout: "ok", stderr: "", exitCode: 0 };
      },
      async startProcess(cmd) {
        ops.push(`start:${cmd}`);
      },
      async destroy() {
        ops.push("destroy");
      },
    };

    const sandbox = createCloudflareSandboxOrchestrator({
      getSandboxHandle: () => mockHandle,
      previewDomain: "preview.ezzo.dev",
    });

    const keys = await generateRoomSigningKeyPair();
    const store = new MemoryControlPlaneStore();
    store.seedOrg({ id: "org_1", slug: "acme", name: "Acme" }, { plan: "team", status: "active" });
    store.seedMembership({ orgId: "org_1", userId: "u_builder", role: "builder" });
    store.seedStack({
      id: "stack_1",
      orgId: "org_1",
      workspaceId: "ws_1",
      slug: "orders",
      name: "Orders",
      protectedMain: false,
      headGraph: structuredClone(sample),
      githubPrMirrorEnabled: false,
    });

    const rooms: RoomBroadcaster = { async broadcast() {}, async evict() {} };
    const app = createControlPlaneApp({
      store,
      roomSigningKey: keys.privateKey,
      rooms,
      sandbox,
      resolveActor: async (req) => {
        const userId = req.headers.get("x-test-user");
        return userId ? { userId, name: userId } : null;
      },
    });

    // 1. Start SSR preview sandbox
    const startRes = await app.request("/rpc/sandboxes/start", {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_builder" },
      body: JSON.stringify({
        workspaceKey: "stack_1:proposal:p_9",
        files: {
          "package.json": '{"name":"web","scripts":{"dev":"astro dev"}}',
          "src/pages/index.astro": "<h1>Hello</h1>",
        },
      }),
    });
    expect(startRes.status).toBe(201);
    const session = (await startRes.json()) as { sessionId: string; previewUrl: string };
    expect(session.previewUrl).toMatch(
      /^https:\/\/sbx-stack-1-proposal-p-9-[0-9a-f]{8}\.preview\.ezzo\.dev$/,
    );
    expect(ops).toContain("write:/workspace/package.json");
    expect(ops).toContain("write:/workspace/src/pages/index.astro");
    expect(ops.some((o) => o.startsWith("exec:cd /workspace && npm install"))).toBe(true);
    expect(ops.some((o) => o.startsWith("start:cd /workspace && npm run dev"))).toBe(true);

    // 2. Incremental file update + deletion
    const patchRes = await app.request(`/rpc/sandboxes/${session.sessionId}/files`, {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-test-user": "u_builder" },
      body: JSON.stringify({
        changed: { "src/pages/index.astro": "<h1>Updated</h1>" },
        removed: ["src/old.ts"],
      }),
    });
    expect(patchRes.status).toBe(200);
    expect(ops).toContain("delete:/workspace/src/old.ts");

    // 3. Stop / destroy sandbox
    const stopRes = await app.request(`/rpc/sandboxes/${session.sessionId}`, {
      method: "DELETE",
      headers: { "x-test-user": "u_builder" },
    });
    expect(stopRes.status).toBe(200);
    expect(ops.at(-1)).toBe("destroy");

    // 4. Rejects path traversal attempts
    await expect(
      sandbox.updateFiles({
        sessionId: session.sessionId,
        changed: { "../../etc/passwd": "nope" },
        removed: [],
      }),
    ).rejects.toThrow("Invalid sandbox file path");
  });
});

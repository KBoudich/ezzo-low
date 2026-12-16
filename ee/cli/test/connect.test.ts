import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateRoomSigningKeyPair } from "@ezzo-low/collab/auth";
import { createControlPlaneApp, type RoomBroadcaster } from "@ezzo-low/ee-control-plane/app";
import { MemoryControlPlaneStore } from "@ezzo-low/ee-control-plane/store";
import { sample } from "@ezzo-low/graph/sample";
import { verifyLocalDeployGuard } from "../src/connect";

describe("P2 #7: ezzo connect CLI local deploy guard", () => {
  test("blocks direct laptop deploys to prod/staging, enforces pinned AWS account, and acquires/releases personal dev stage", async () => {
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
      protectedMain: true,
      headGraph: structuredClone(sample),
      githubPrMirrorEnabled: false,
    });
    await store.upsertWorkspaceEnvironment({
      workspaceId: "ws_1",
      stage: "dev-alice",
      awsAccountId: "123456789012",
      minDeployRole: "builder",
      updatedBy: "u_admin",
    });

    const rooms: RoomBroadcaster = { async broadcast() {}, async evict() {} };
    const app = createControlPlaneApp({
      store,
      roomSigningKey: keys.privateKey,
      rooms,
      resolveActor: async (req) => {
        const userId = req.headers.get("x-test-user");
        return userId ? { userId, name: "Alice" } : null;
      },
    });
    const fetchImpl = (input: RequestInfo | URL, init?: RequestInit) =>
      Promise.resolve(app.request(String(input), init));

    // 1. Direct laptop deploy to `prod` blocked locally before even hitting server
    const prodBlocked = await verifyLocalDeployGuard({
      controlPlaneUrl: "https://api.ezzo.dev",
      stackId: "stack_1",
      stage: "prod",
      callerAwsAccountId: "123456789012",
      headers: { "x-test-user": "u_builder" },
      fetchImpl,
    });
    expect(prodBlocked.allowed).toBe(false);
    if (!prodBlocked.allowed) expect(prodBlocked.status).toBe(403);

    // 2. Wrong AWS account on personal stage -> blocked by Control Plane account pin (403)
    const wrongAccount = await verifyLocalDeployGuard({
      controlPlaneUrl: "https://api.ezzo.dev",
      stackId: "stack_1",
      stage: "dev-alice",
      callerAwsAccountId: "999999999999",
      headers: { "x-test-user": "u_builder" },
      fetchImpl,
    });
    expect(wrongAccount.allowed).toBe(false);
    if (!wrongAccount.allowed) expect(wrongAccount.error).toContain("123456789012");

    // 3. Matching AWS account on personal stage -> acquires lease, blocks concurrent run, then releases cleanly
    const ok = await verifyLocalDeployGuard({
      controlPlaneUrl: "https://api.ezzo.dev",
      stackId: "stack_1",
      stage: "dev-alice",
      callerAwsAccountId: "123456789012",
      headers: { "x-test-user": "u_builder" },
      fetchImpl,
    });
    expect(ok.allowed).toBe(true);

    const concurrent = await verifyLocalDeployGuard({
      controlPlaneUrl: "https://api.ezzo.dev",
      stackId: "stack_1",
      stage: "dev-alice",
      callerAwsAccountId: "123456789012",
      headers: { "x-test-user": "u_builder" },
      fetchImpl,
    });
    expect(concurrent.allowed).toBe(false);
    if (!concurrent.allowed) expect(concurrent.status).toBe(409);

    if (ok.allowed) await ok.release("succeeded");
    expect(await store.getDeployLock("stack_1", "dev-alice")).toBeNull();
  });

  test("sanity: temp project dir can hold lowcode/app.graph.json", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ezzo-cli-test-"));
    try {
      await writeFile(join(dir, "graph.json"), JSON.stringify(sample));
      const readBack = JSON.parse(await readFile(join(dir, "graph.json"), "utf8"));
      expect(readBack.nodes).toHaveLength(sample.nodes.length);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

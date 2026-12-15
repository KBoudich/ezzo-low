import { describe, expect, test } from "bun:test";
import { generateRoomSigningKeyPair } from "@ezzo-low/collab/auth";
import type { GovernanceEvent } from "@ezzo-low/collab/protocol";
import { sample } from "@ezzo-low/graph/sample";
import { createControlPlaneApp, type RoomBroadcaster } from "../src/app";
import { MemoryControlPlaneStore } from "../src/store";

describe("Phase 5: Stage Deploy Leases, Environment RBAC & Cloud Account Pinning", () => {
  async function setup() {
    const keys = await generateRoomSigningKeyPair();
    const store = new MemoryControlPlaneStore();
    store.seedOrg({ id: "org_1", slug: "acme", name: "Acme" }, { plan: "team", status: "active" });
    store.seedMembership({ orgId: "org_1", userId: "u_admin", role: "admin" });
    store.seedMembership({ orgId: "org_1", userId: "u_arch", role: "architect" });
    store.seedMembership({ orgId: "org_1", userId: "u_builder", role: "builder" });
    store.seedMembership({ orgId: "org_1", userId: "u_reviewer", role: "reviewer" });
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

    const broadcasts: Array<{ roomId: string; event: GovernanceEvent }> = [];
    const rooms: RoomBroadcaster = {
      async broadcast(roomId, event) {
        broadcasts.push({ roomId, event });
      },
      async evict() {},
    };

    const app = createControlPlaneApp({
      store,
      roomSigningKey: keys.privateKey,
      rooms,
      resolveActor: async (req) => {
        const userId = req.headers.get("x-test-user");
        return userId ? { userId, name: userId === "u_arch" ? "Alice" : "Bob" } : null;
      },
    });
    return { app, store, broadcasts };
  }

  test("only Admin/Owner can pin AWS/Cloudflare accounts; local callers on wrong account are blocked with 403", async () => {
    const { app } = await setup();

    // Builder cannot bind cloud accounts
    const builderPin = await app.request("/rpc/stacks/stack_1/environments/staging", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-test-user": "u_builder" },
      body: JSON.stringify({
        awsAccountId: "123456789012",
        cloudflareAccountId: "0123456789abcdef0123456789abcdef",
      }),
    });
    expect(builderPin.status).toBe(403);

    // Admin pins AWS & Cloudflare accounts to staging
    const adminPin = await app.request("/rpc/stacks/stack_1/environments/staging", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-test-user": "u_admin" },
      body: JSON.stringify({
        awsAccountId: "123456789012",
        oidcRoleArn: "arn:aws:iam::123456789012:role/ezzo-staging",
        cloudflareAccountId: "0123456789abcdef0123456789abcdef",
        minDeployRole: "architect",
      }),
    });
    expect(adminPin.status).toBe(200);

    // Architect trying to deploy with mismatched local AWS profile -> 403
    const wrongAws = await app.request("/rpc/stacks/stack_1/deploys/acquire", {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_arch" },
      body: JSON.stringify({ stage: "staging", callerAwsAccountId: "999999999999" }),
    });
    expect(wrongAws.status).toBe(403);
    expect(((await wrongAws.json()) as { error: string }).error).toContain("123456789012");

    // Architect with mismatched Cloudflare account -> 403
    const wrongCf = await app.request("/rpc/stacks/stack_1/deploys/acquire", {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_arch" },
      body: JSON.stringify({
        stage: "staging",
        callerAwsAccountId: "123456789012",
        callerCloudflareAccountId: "ffffffffffffffffffffffffffffffff",
      }),
    });
    expect(wrongCf.status).toBe(403);
  });

  test("enforces Environment RBAC (Builder allowed on dev/pr-*, blocked on staging/prod) and prevents concurrent deploys with 409 + 0x02 broadcasts", async () => {
    const { app, broadcasts } = await setup();

    // Builder blocked from staging, allowed on pr-17
    const builderStaging = await app.request("/rpc/stacks/stack_1/deploys/acquire", {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_builder" },
      body: JSON.stringify({ stage: "staging" }),
    });
    expect(builderStaging.status).toBe(403);

    const builderPr = await app.request("/rpc/stacks/stack_1/deploys/acquire", {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_builder" },
      body: JSON.stringify({ stage: "pr-17" }),
    });
    expect(builderPr.status).toBe(201);

    // Architect acquires staging lock -> broadcasts deploy.started
    const archStart = await app.request("/rpc/stacks/stack_1/deploys/acquire", {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_arch" },
      body: JSON.stringify({ stage: "staging", runId: "run_1" }),
    });
    expect(archStart.status).toBe(201);
    expect(broadcasts.at(-1)?.event.type).toBe("deploy.started");

    // Admin tries to deploy staging at the same time -> 409 Conflict with active holder info
    const conflict = await app.request("/rpc/stacks/stack_1/deploys/acquire", {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_admin" },
      body: JSON.stringify({ stage: "staging", runId: "run_2" }),
    });
    expect(conflict.status).toBe(409);
    const conflictBody = (await conflict.json()) as { error: string; lock: { holderName: string } };
    expect(conflictBody.lock.holderName).toBe("Alice");

    // Builder cannot release Alice's lock -> 403
    const badRelease = await app.request("/rpc/stacks/stack_1/deploys/release", {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_builder" },
      body: JSON.stringify({ stage: "staging" }),
    });
    expect(badRelease.status).toBe(403);

    // Alice releases lock -> broadcasts deploy.finished, and Admin can now acquire
    const okRelease = await app.request("/rpc/stacks/stack_1/deploys/release", {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_arch" },
      body: JSON.stringify({ stage: "staging", runId: "run_1", outcome: "succeeded" }),
    });
    expect(okRelease.status).toBe(200);
    expect(broadcasts.at(-1)?.event.type).toBe("deploy.finished");

    const secondStart = await app.request("/rpc/stacks/stack_1/deploys/acquire", {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_admin" },
      body: JSON.stringify({ stage: "staging", runId: "run_2" }),
    });
    expect(secondStart.status).toBe(201);
  });
});

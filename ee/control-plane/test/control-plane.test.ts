import { describe, expect, test } from "bun:test";
import { generateRoomSigningKeyPair, verifyRoomToken } from "@ezzo-low/collab/auth";
import type { GovernanceEvent } from "@ezzo-low/collab/protocol";
import { createControlPlaneApp, type RoomBroadcaster } from "../src/app";
import { MemoryControlPlaneStore } from "../src/store";

async function signStripeHeader(body: string, secret: string, ts = 1_700_000_000): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}.${body}`)),
  );
  const hex = Array.from(mac)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `t=${ts},v1=${hex}`;
}

describe("ee/control-plane Hono RPC", () => {
  async function setup() {
    const keys = await generateRoomSigningKeyPair();
    const store = new MemoryControlPlaneStore();
    store.seedOrg(
      { id: "org_1", slug: "acme", name: "Acme Corp" },
      { plan: "team", status: "active" },
    );
    store.seedMembership({ orgId: "org_1", userId: "u_admin", role: "admin" });
    store.seedMembership({ orgId: "org_1", userId: "u_builder", role: "builder" });
    store.seedMembership({ orgId: "org_1", userId: "u_reviewer", role: "reviewer" });
    store.seedStack({
      id: "stack_1",
      orgId: "org_1",
      workspaceId: "ws_1",
      slug: "orders",
      name: "Orders API",
      protectedMain: true,
      githubPrMirrorEnabled: true,
    });

    const broadcasts: Array<{ roomId: string; event: GovernanceEvent }> = [];
    const evictions: Array<{ roomId: string; userId: string; reason: string }> = [];
    const rooms: RoomBroadcaster = {
      async broadcast(roomId, event) {
        broadcasts.push({ roomId, event });
      },
      async evict(roomId, userId, reason) {
        evictions.push({ roomId, userId, reason });
      },
    };

    const stripeSecret = "whsec_test_secret";
    const app = createControlPlaneApp({
      store,
      roomSigningKey: keys.privateKey,
      stripeWebhookSecret: stripeSecret,
      rooms,
      resolveActor: async (req) => {
        const userId = req.headers.get("x-test-user");
        if (!userId) return null;
        return { userId, name: userId === "u_admin" ? "Ada" : "Bob", color: "#2563eb" };
      },
    });

    return { app, store, keys, broadcasts, evictions, stripeSecret };
  }

  test("mints Ed25519 Room JWT enforcing protectedMain (viewer on main, editor on proposal branch) and reviewer role", async () => {
    const { app, keys } = await setup();

    // Builder on protected main -> viewer
    const resMain = await app.request("/rpc/rooms/token", {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_builder" },
      body: JSON.stringify({ stackId: "stack_1", branch: "main" }),
    });
    expect(resMain.status).toBe(200);
    const mainBody = (await resMain.json()) as { token: string; roomId: string; role: string };
    expect(mainBody.role).toBe("viewer");
    const verifiedMain = await verifyRoomToken(mainBody.token, keys.publicKey, mainBody.roomId);
    expect(verifiedMain?.role).toBe("viewer");

    // Builder on proposal branch -> editor
    const resProp = await app.request("/rpc/rooms/token", {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_builder" },
      body: JSON.stringify({ stackId: "stack_1", branch: "proposal:p_42" }),
    });
    expect(resProp.status).toBe(200);
    const propBody = (await resProp.json()) as { token: string; roomId: string; role: string };
    expect(propBody.role).toBe("editor");
    expect(propBody.roomId).toBe("stack_1:proposal:p_42");

    // Reviewer on proposal branch -> still viewer
    const resRev = await app.request("/rpc/rooms/token", {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_reviewer" },
      body: JSON.stringify({ stackId: "stack_1", branch: "proposal:p_42" }),
    });
    expect(((await resRev.json()) as { role: string }).role).toBe("viewer");
  });

  test("creates anchored discussion thread, replies, resolves, and broadcasts 0x02 governance events", async () => {
    const { app, broadcasts, store } = await setup();

    const createRes = await app.request("/rpc/stacks/stack_1/threads", {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_reviewer" },
      body: JSON.stringify({
        anchor: { kind: "node_prop", nodeId: "n2", propPath: "memory" },
        body: "Can we drop this Lambda from 1024 MB to 512 MB?",
      }),
    });
    expect(createRes.status).toBe(201);
    const { thread } = (await createRes.json()) as { thread: { id: string; comments: unknown[] } };
    expect(thread.comments).toHaveLength(1);
    expect(broadcasts[0]?.event.type).toBe("comment.thread_created");
    expect(store.auditLogs.at(-1)?.action).toBe("comment.thread_created");

    const replyRes = await app.request(`/rpc/threads/${thread.id}/comments`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_builder" },
      body: JSON.stringify({ body: "Good call, updated to 512 MB." }),
    });
    expect(replyRes.status).toBe(201);
    expect(broadcasts[1]?.event.type).toBe("comment.created");

    const resolveRes = await app.request(`/rpc/threads/${thread.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-test-user": "u_builder" },
      body: JSON.stringify({ status: "resolved" }),
    });
    expect(resolveRes.status).toBe(200);
    expect(broadcasts[2]?.event.type).toBe("comment.thread_updated");
  });

  test("admin revoking a member evicts them from all org rooms; builder cannot revoke", async () => {
    const { app, evictions } = await setup();

    const denied = await app.request("/rpc/orgs/org_1/members/u_reviewer/revoke", {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_builder" },
      body: JSON.stringify({ reason: "Unauthorized attempt" }),
    });
    expect(denied.status).toBe(403);

    const ok = await app.request("/rpc/orgs/org_1/members/u_reviewer/revoke", {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_admin" },
      body: JSON.stringify({ reason: "Offboarded" }),
    });
    expect(ok.status).toBe(200);
    expect(evictions).toEqual([{ roomId: "stack_1", userId: "u_reviewer", reason: "Offboarded" }]);
  });

  test("verifies Stripe HMAC webhook and updates org entitlements (blocking room tokens when canceled)", async () => {
    const { app, stripeSecret } = await setup();
    const payload = JSON.stringify({
      type: "customer.subscription.deleted",
      data: {
        object: {
          id: "sub_123",
          customer: "cus_123",
          status: "canceled",
          metadata: { orgId: "org_1", plan: "team", seatLimit: 10 },
        },
      },
    });

    const badSig = await app.request("/webhooks/stripe", {
      method: "POST",
      headers: { "stripe-signature": "t=1,v1=deadbeef" },
      body: payload,
    });
    expect(badSig.status).toBe(400);

    const goodSig = await signStripeHeader(payload, stripeSecret);
    const ok = await app.request("/webhooks/stripe", {
      method: "POST",
      headers: { "stripe-signature": goodSig },
      body: payload,
    });
    expect(ok.status).toBe(200);

    // Room token now returns 402 Payment Required
    const blocked = await app.request("/rpc/rooms/token", {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_builder" },
      body: JSON.stringify({ stackId: "stack_1", branch: "main" }),
    });
    expect(blocked.status).toBe(402);
  });
});

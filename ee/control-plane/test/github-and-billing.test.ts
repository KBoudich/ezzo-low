import { describe, expect, test } from "bun:test";
import { generateRoomSigningKeyPair } from "@ezzo-low/collab/auth";
import { sample } from "@ezzo-low/graph/sample";
import { createControlPlaneApp, type RoomBroadcaster } from "../src/app";
import { createStripeBillingClient } from "../src/billing";
import { createGitHubAppMirror } from "../src/githubMirror";
import { MemoryControlPlaneStore } from "../src/store";

describe("Production GitHub App PR Mirror & Governance Check Run", () => {
  test("creates proposal branch, commits lowcode/app.graph.json, opens PR, posts Ezzo Governance check run, and squash-merges", async () => {
    const calls: Array<{ method: string; path: string; body?: unknown }> = [];
    const mockFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, path: url.pathname, body });

      if (method === "GET" && url.pathname === "/repos/acme/orders") {
        return Response.json({ default_branch: "main" });
      }
      if (method === "GET" && url.pathname === "/repos/acme/orders/git/ref/heads/ezzo/proposal-1") {
        return new Response("Not Found", { status: 404 });
      }
      if (method === "GET" && url.pathname === "/repos/acme/orders/git/ref/heads/main") {
        return Response.json({ object: { sha: "base_sha_123" } });
      }
      if (method === "POST" && url.pathname === "/repos/acme/orders/git/refs") {
        return Response.json({ ref: "refs/heads/ezzo/proposal-1" }, { status: 201 });
      }
      if (method === "GET" && url.pathname.includes("/contents/lowcode/app.graph.json")) {
        return new Response("Not Found", { status: 404 });
      }
      if (method === "PUT" && url.pathname.includes("/contents/lowcode/app.graph.json")) {
        return Response.json({ commit: { sha: "head_sha_456" } }, { status: 201 });
      }
      if (method === "POST" && url.pathname === "/repos/acme/orders/pulls") {
        return Response.json({ number: 42 }, { status: 201 });
      }
      if (method === "POST" && url.pathname === "/repos/acme/orders/check-runs") {
        return Response.json({ id: 99 }, { status: 201 });
      }
      if (method === "PUT" && url.pathname === "/repos/acme/orders/pulls/42/merge") {
        return Response.json({ merged: true });
      }
      return new Response("Unexpected call", { status: 500 });
    };

    const mirror = createGitHubAppMirror({
      getToken: async () => "ghs_test_token",
      fetchImpl: mockFetch,
    });

    const synced = await mirror.syncPullRequest({
      repoFullName: "acme/orders",
      branch: "ezzo/proposal-1",
      title: "Add Orders DLQ",
      bodyMarkdown: "## Impact\n+$0.50/mo",
      graph: sample,
    });
    expect(synced).toEqual({ prNumber: 42, headSha: "head_sha_456" });

    await mirror.setGovernanceCheckRun?.({
      repoFullName: "acme/orders",
      headSha: "head_sha_456",
      mergeable: false,
      reasons: ["1 blocking challenge must be verified"],
    });
    const checkCall = calls.find((c) => c.path.endsWith("/check-runs"));
    expect((checkCall?.body as { conclusion?: string } | undefined)?.conclusion).toBe(
      "action_required",
    );

    await mirror.mergePullRequest({ repoFullName: "acme/orders", prNumber: 42 });
    const mergeCall = calls.find((c) => c.path.endsWith("/pulls/42/merge"));
    expect((mergeCall?.body as { merge_method?: string } | undefined)?.merge_method).toBe("squash");
  });
});

describe("Stripe Checkout & Customer Portal Billing RPCs", () => {
  test("Admin/Owner can create Checkout and Portal sessions; Builder is rejected with 403", async () => {
    const keys = await generateRoomSigningKeyPair();
    const store = new MemoryControlPlaneStore();
    store.seedOrg(
      { id: "org_1", slug: "acme", name: "Acme" },
      { plan: "free", status: "active", stripeCustomerId: "cus_abc123" },
    );
    store.seedMembership({ orgId: "org_1", userId: "u_admin", role: "admin" });
    store.seedMembership({ orgId: "org_1", userId: "u_builder", role: "builder" });

    const stripeCalls: Array<{ path: string; body: string }> = [];
    const billing = createStripeBillingClient({
      secretKey: "sk_test_123",
      priceIds: { team: "price_team_monthly" },
      fetchImpl: async (input, init) => {
        const url = new URL(String(input));
        stripeCalls.push({ path: url.pathname, body: String(init?.body ?? "") });
        if (url.pathname === "/v1/checkout/sessions") {
          return Response.json({
            id: "cs_test_1",
            url: "https://checkout.stripe.com/c/pay/cs_test_1",
          });
        }
        return Response.json({ url: "https://billing.stripe.com/p/session/bps_1" });
      },
    });

    const rooms: RoomBroadcaster = { async broadcast() {}, async evict() {} };
    const app = createControlPlaneApp({
      store,
      roomSigningKey: keys.privateKey,
      rooms,
      billing,
      resolveActor: async (req) => {
        const userId = req.headers.get("x-test-user");
        return userId ? { userId, name: userId } : null;
      },
    });

    const builderCheckout = await app.request("/rpc/orgs/org_1/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_builder" },
      body: JSON.stringify({
        plan: "team",
        seats: 5,
        successUrl: "https://app.ezzo.dev/billing?ok=1",
        cancelUrl: "https://app.ezzo.dev/billing?cancel=1",
      }),
    });
    expect(builderCheckout.status).toBe(403);

    const adminCheckout = await app.request("/rpc/orgs/org_1/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_admin" },
      body: JSON.stringify({
        plan: "team",
        seats: 5,
        successUrl: "https://app.ezzo.dev/billing?ok=1",
        cancelUrl: "https://app.ezzo.dev/billing?cancel=1",
      }),
    });
    expect(adminCheckout.status).toBe(201);
    const checkoutBody = (await adminCheckout.json()) as { sessionId: string; url: string };
    expect(checkoutBody.url).toContain("checkout.stripe.com");
    expect(stripeCalls[0]?.body).toContain("price_team_monthly");
    expect(stripeCalls[0]?.body).toContain("org_1");

    const portalRes = await app.request("/rpc/orgs/org_1/billing/portal", {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_admin" },
      body: JSON.stringify({ returnUrl: "https://app.ezzo.dev/settings" }),
    });
    expect(portalRes.status).toBe(200);
    expect(((await portalRes.json()) as { url: string }).url).toContain("billing.stripe.com");
  });
});

import { describe, expect, test } from "bun:test";
import { generateRoomSigningKeyPair } from "@ezzo-low/collab/auth";
import { createControlPlaneApp } from "../src/app";
import { createStripeBillingClient } from "../src/billing";
import { MemoryControlPlaneStore } from "../src/store";
import {
  buildCouponParams,
  describeDiscount,
  generateVoucherCode,
  judgeRedemption,
  normalizeVoucherCode,
} from "../src/voucher";

describe("Voucher pure helpers", () => {
  test("generates unambiguous EZZO-XXXXXXXX codes and normalizes user input", () => {
    const code = generateVoucherCode();
    expect(code).toMatch(/^EZZO-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/);
    expect(normalizeVoucherCode("  launch-50  ")).toBe("LAUNCH-50");
    expect(normalizeVoucherCode("ab")).toBeNull();
    expect(normalizeVoucherCode("BAD CODE!")).toBeNull();
  });

  test("builds Stripe coupon params and validates bounds", () => {
    expect(
      buildCouponParams({ kind: "percent", value: 100, duration: "once", name: "QA 100%" }),
    ).toEqual({
      duration: "once",
      name: "QA 100%",
      percent_off: "100",
    });
    expect(
      buildCouponParams({
        kind: "amount",
        value: 1900,
        duration: "repeating",
        durationMonths: 3,
      }),
    ).toEqual({
      duration: "repeating",
      duration_in_months: "3",
      amount_off: "1900",
      currency: "eur",
    });
    expect(() => buildCouponParams({ kind: "percent", value: 150, duration: "once" })).toThrow();
    expect(() =>
      buildCouponParams({ kind: "percent", value: 20, duration: "repeating" }),
    ).toThrow();
  });

  test("judges voucher redemption safely without leaking other-org codes", () => {
    const base = {
      active: true,
      customerId: "cus_1",
      maxRedemptions: 1,
      timesRedeemed: 0,
      expiresAt: 2000,
    };
    expect(
      judgeRedemption(base, { customerId: "cus_1", hasDiscount: false, nowSeconds: 1000 }),
    ).toBeNull();
    expect(
      judgeRedemption(base, { customerId: "cus_other", hasDiscount: false, nowSeconds: 1000 }),
    ).toBe("unknown");
    expect(
      judgeRedemption(
        { ...base, timesRedeemed: 1 },
        { customerId: "cus_1", hasDiscount: false, nowSeconds: 1000 },
      ),
    ).toBe("used_up");
    expect(
      judgeRedemption(base, { customerId: "cus_1", hasDiscount: true, nowSeconds: 1000 }),
    ).toBe("already_discounted");
  });

  test("describes percent and amount discounts cleanly", () => {
    expect(
      describeDiscount({ percent_off: 50, duration: "repeating", duration_in_months: 3 }),
    ).toBe("50% off for 3 months");
    expect(describeDiscount({ amount_off: 1900, duration: "forever" })).toBe("€19.00 off forever");
    expect(describeDiscount({ percent_off: 100, duration: "once" })).toBe(
      "100% off (next invoice)",
    );
  });
});

describe("Platform Management Console & Stripe Voucher APIs", () => {
  async function setup() {
    const { privateKey } = await generateRoomSigningKeyPair();
    const store = new MemoryControlPlaneStore();
    store.seedOrg(
      { id: "org_acme", slug: "acme", name: "Acme Cloud" },
      { plan: "free", status: "active", seatLimit: 1 },
    );
    store.seedMembership({ orgId: "org_acme", userId: "u_owner", role: "owner" });

    // In-memory mock Stripe API
    const coupons = new Map<string, Record<string, unknown>>();
    const promos = new Map<string, Record<string, unknown>>();
    const subscriptions = new Map<string, Record<string, unknown>>([
      ["sub_acme", { id: "sub_acme", status: "active", customer: "cus_acme", discounts: [] }],
    ]);
    let seq = 1;

    const billing = createStripeBillingClient({
      secretKey: "sk_test_mock",
      priceIds: { team: "price_team", enterprise: "price_ent" },
      fetchImpl: async (input, init) => {
        const url = new URL(String(input));
        const method = (init?.method ?? "GET").toUpperCase();
        const body = new URLSearchParams(typeof init?.body === "string" ? init.body : "");

        if (method === "POST" && url.pathname === "/v1/customers") {
          const id = `cus_auto_${seq++}`;
          return Response.json({ id });
        }
        if (method === "POST" && url.pathname === "/v1/coupons") {
          const id = `cpn_${seq++}`;
          const coupon = {
            id,
            duration: body.get("duration") ?? "once",
            duration_in_months: body.get("duration_in_months")
              ? Number(body.get("duration_in_months"))
              : null,
            percent_off: body.get("percent_off") ? Number(body.get("percent_off")) : null,
            amount_off: body.get("amount_off") ? Number(body.get("amount_off")) : null,
            currency: body.get("currency") ?? null,
          };
          coupons.set(id, coupon);
          return Response.json(coupon);
        }
        if (method === "POST" && url.pathname === "/v1/promotion_codes") {
          const id = `promo_${seq++}`;
          const couponId = body.get("promotion[coupon]") ?? "";
          const promo = {
            id,
            code: body.get("code") ?? "EZZO-TEST",
            active: true,
            customer: body.get("customer") ?? null,
            max_redemptions: body.get("max_redemptions")
              ? Number(body.get("max_redemptions"))
              : null,
            times_redeemed: 0,
            expires_at: body.get("expires_at") ? Number(body.get("expires_at")) : null,
            created: Math.floor(Date.now() / 1000),
            promotion: { type: "coupon", coupon: coupons.get(couponId) ?? null },
          };
          promos.set(id, promo);
          return Response.json(promo);
        }
        if (method === "GET" && url.pathname === "/v1/promotion_codes") {
          const filterCustomer = url.searchParams.get("customer");
          const filterCode = url.searchParams.get("code");
          const filterActive = url.searchParams.get("active");
          const data = Array.from(promos.values()).filter((p) => {
            if (filterCustomer && p.customer !== filterCustomer) return false;
            if (filterCode && p.code !== filterCode) return false;
            if (filterActive === "true" && !p.active) return false;
            return true;
          });
          return Response.json({ data });
        }
        if (url.pathname.startsWith("/v1/promotion_codes/")) {
          const id = decodeURIComponent(url.pathname.split("/").pop()!);
          const promo = promos.get(id);
          if (!promo)
            return Response.json({ error: { message: "No such promo" } }, { status: 404 });
          if (method === "POST" && body.get("active") === "false") {
            promo.active = false;
          }
          return Response.json(promo);
        }
        if (url.pathname.startsWith("/v1/subscriptions/")) {
          const id = decodeURIComponent(url.pathname.split("/").pop()!);
          const sub = subscriptions.get(id);
          if (!sub) return Response.json({ error: { message: "No such sub" } }, { status: 404 });
          if (method === "POST") {
            const promoCodeId = body.get("discounts[0][promotion_code]");
            if (promoCodeId) {
              sub.discounts = [{ id: `di_${seq++}`, promotion_code: promoCodeId }];
            } else if (body.has("discounts") && body.get("discounts") === "") {
              sub.discounts = [];
            }
          }
          return Response.json(sub);
        }
        return Response.json(
          { error: { message: `Unhandled ${method} ${url.pathname}` } },
          { status: 404 },
        );
      },
    });

    const app = createControlPlaneApp({
      store,
      roomSigningKey: privateKey,
      rooms: { broadcast: async () => {}, evict: async () => {} },
      billing,
      platformAdminSeedEmail: "operator@ezzo.app",
      resolveActor: async (req) => {
        const uid = req.headers.get("x-user");
        const email = req.headers.get("x-email") ?? undefined;
        if (!uid) return null;
        return { userId: uid, name: uid, ...(email ? { email } : {}) };
      },
    });

    return { app, store, subscriptions };
  }

  test("hides platform endpoints with 404 for non-admins and bootstraps seed operator once", async () => {
    const { app } = await setup();

    const nonAdminMe = await app.request("/rpc/platform/me", {
      headers: { "x-user": "u_owner", "x-email": "user@acme.com" },
    });
    expect(nonAdminMe.status).toBe(200);
    expect(await nonAdminMe.json()).toMatchObject({ isPlatformAdmin: false });

    const nonAdminOrgs = await app.request("/rpc/platform/orgs", {
      headers: { "x-user": "u_owner", "x-email": "user@acme.com" },
    });
    expect(nonAdminOrgs.status).toBe(404);

    // Seed operator hits /rpc/platform/me and gets bootstrapped as superadmin
    const adminMe = await app.request("/rpc/platform/me", {
      headers: { "x-user": "u_op", "x-email": "operator@ezzo.app" },
    });
    expect(await adminMe.json()).toMatchObject({
      isPlatformAdmin: true,
      role: "superadmin",
      billingConfigured: true,
    });

    const adminOrgs = await app.request("/rpc/platform/orgs", {
      headers: { "x-user": "u_op", "x-email": "operator@ezzo.app" },
    });
    expect(adminOrgs.status).toBe(200);
    const body = (await adminOrgs.json()) as { orgs: Array<{ id: string }> };
    expect(body.orgs.map((o) => o.id)).toContain("org_acme");
  });

  test("supports entitlement override, org suspend/reactivate, and audit logging", async () => {
    const { app } = await setup();
    const adminHeaders = {
      "x-user": "u_op",
      "x-email": "operator@ezzo.app",
      "content-type": "application/json",
    };

    const patchRes = await app.request("/rpc/platform/orgs/org_acme/entitlement", {
      method: "PATCH",
      headers: adminHeaders,
      body: JSON.stringify({ plan: "enterprise", status: "active", seatLimit: 25 }),
    });
    expect(patchRes.status).toBe(200);
    expect(
      (await patchRes.json()) as { entitlement: { plan: string; seatLimit: number } },
    ).toMatchObject({
      entitlement: { plan: "enterprise", seatLimit: 25 },
    });

    const suspendRes = await app.request("/rpc/platform/orgs/org_acme/suspend", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ reason: "Abuse review" }),
    });
    expect(suspendRes.status).toBe(200);

    const reactivateRes = await app.request("/rpc/platform/orgs/org_acme/reactivate", {
      method: "POST",
      headers: adminHeaders,
    });
    expect(reactivateRes.status).toBe(200);

    const auditRes = await app.request("/rpc/platform/audit?orgId=org_acme", {
      headers: adminHeaders,
    });
    const audit = (await auditRes.json()) as { entries: Array<{ action: string }> };
    expect(audit.entries.map((e) => e.action)).toEqual([
      "org.reactivate",
      "org.suspend",
      "entitlement.update",
    ]);
  });

  test("creates, lists, redeems, and revokes Stripe vouchers (including removing from subscription)", async () => {
    const { app, store, subscriptions } = await setup();
    const adminHeaders = {
      "x-user": "u_op",
      "x-email": "operator@ezzo.app",
      "content-type": "application/json",
    };

    // Give org_acme an active subscription
    await store.upsertEntitlement({
      orgId: "org_acme",
      plan: "team",
      status: "active",
      seatLimit: 5,
      stripeCustomerId: "cus_acme",
      stripeSubscriptionId: "sub_acme",
      policyDefaults: {
        minArchitectApprovals: 1,
        requireSecondPersonForSecurityWaiver: true,
        dismissStaleApprovals: true,
      },
    });

    // 1. Operator creates an org-reserved 100% off voucher
    const createRes = await app.request("/rpc/platform/vouchers", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        orgId: "org_acme",
        kind: "percent",
        value: 100,
        duration: "repeating",
        durationMonths: 3,
        code: "QA-FREE-100",
        maxRedemptions: 1,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      code: string;
      promotionCodeId: string;
      label: string;
    };
    expect(created.code).toBe("QA-FREE-100");
    expect(created.label).toBe("100% off for 3 months");

    // 2. Org owner redeems the voucher on their active subscription
    const redeemRes = await app.request("/rpc/orgs/org_acme/billing/redeem-voucher", {
      method: "POST",
      headers: { "x-user": "u_owner", "content-type": "application/json" },
      body: JSON.stringify({ code: "qa-free-100" }),
    });
    expect(redeemRes.status).toBe(200);
    expect(await redeemRes.json()).toMatchObject({
      ok: true,
      code: "QA-FREE-100",
      label: "100% off for 3 months",
    });

    // 3. Second redemption fails with 409 already_discounted
    const secondRedeem = await app.request("/rpc/orgs/org_acme/billing/redeem-voucher", {
      method: "POST",
      headers: { "x-user": "u_owner", "content-type": "application/json" },
      body: JSON.stringify({ code: "QA-FREE-100" }),
    });
    expect(secondRedeem.status).toBe(409);

    // 4. Operator lists org vouchers and sees appliedToSubscription: true
    const listRes = await app.request("/rpc/platform/vouchers?orgId=org_acme", {
      headers: adminHeaders,
    });
    const listData = (await listRes.json()) as {
      vouchers: Array<{ id: string; appliedToSubscription: boolean }>;
    };
    expect(listData.vouchers).toHaveLength(1);
    expect(listData.vouchers[0]?.appliedToSubscription).toBe(true);

    // 5. Operator revokes voucher AND removes it from the active subscription
    const revokeRes = await app.request(
      `/rpc/platform/vouchers/${encodeURIComponent(created.promotionCodeId)}/revoke`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ orgId: "org_acme", removeFromSubscription: true }),
      },
    );
    expect(revokeRes.status).toBe(200);
    expect(await revokeRes.json()).toMatchObject({
      ok: true,
      code: "QA-FREE-100",
      removedFromSubscription: true,
    });
    expect(((subscriptions.get("sub_acme")?.discounts as unknown[] | undefined) ?? []).length).toBe(
      0,
    );
  });

  test("resolves 'personal' org alias for billing status and enforces 14-day trial expiration", async () => {
    const { app, store } = await setup();
    const res = await app.request("/rpc/orgs/personal/billing", {
      headers: { "x-user": "u_solo", "x-email": "solo@ezzo.app" },
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      orgId: string;
      plan: string;
      status: string;
      trialEndsAt: string | null;
      trialExpired: boolean;
      billingConfigured: boolean;
    };
    expect(data.orgId).toBeTruthy();
    expect(data.status).toBe("trialing");
    expect(data.trialEndsAt).toBeTruthy();
    expect(data.trialExpired).toBe(false);
    expect(data.billingConfigured).toBe(true);

    // Expire the trial via Platform Console entitlement override
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const expireRes = await app.request(`/rpc/platform/orgs/${data.orgId}/entitlement`, {
      method: "PATCH",
      headers: {
        "x-user": "u_op",
        "x-email": "operator@ezzo.app",
        "content-type": "application/json",
      },
      body: JSON.stringify({ plan: "team", status: "trialing", seatLimit: 5, graceUntil: pastIso }),
    });
    expect(expireRes.status).toBe(200);

    // Billing reports trialExpired: true, and collab room token is blocked with 402
    const afterRes = await app.request("/rpc/orgs/personal/billing", {
      headers: { "x-user": "u_solo", "x-email": "solo@ezzo.app" },
    });
    expect(await afterRes.json()).toMatchObject({ trialExpired: true });

    const stack = await store.createStack({
      orgId: data.orgId,
      slug: "demo",
      name: "Demo",
      headGraph: { version: 1, components: [], connections: [] } as never,
    });
    const tokenRes = await app.request("/rpc/rooms/token", {
      method: "POST",
      headers: { "x-user": "u_solo", "content-type": "application/json" },
      body: JSON.stringify({ stackId: stack.id, branch: "main" }),
    });
    expect(tokenRes.status).toBe(402);
    expect(await tokenRes.json()).toMatchObject({
      error: "Your 14-day trial has ended — upgrade to Team or Enterprise to continue.",
    });
  });
});

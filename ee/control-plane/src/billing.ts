import type { PlanTier } from "./db/schema";
import { buildCouponParams, describeDiscount, type VoucherInput } from "./voucher";

export interface StripeBillingConfig {
  secretKey: string;
  priceIds: Partial<Record<Exclude<PlanTier, "free">, string>>;
  apiBaseUrl?: string;
  fetchImpl?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

export interface StripeCouponObj {
  id: string;
  percent_off?: number | null;
  amount_off?: number | null;
  currency?: string | null;
  duration: string;
  duration_in_months?: number | null;
  name?: string | null;
}

export interface StripePromotionCodeObj {
  id: string;
  code: string;
  active: boolean;
  customer: string | { id: string } | null;
  max_redemptions: number | null;
  times_redeemed: number;
  expires_at: number | null;
  created?: number;
  coupon?: StripeCouponObj | string | null;
  promotion?: { coupon?: StripeCouponObj | string | null } | null;
}

export interface StripeSubscriptionDiscount {
  id: string;
  promotion_code?: string | { id: string } | null;
}

export interface StripeSubscriptionObj {
  id: string;
  status: string;
  customer: string | { id: string };
  discounts?: Array<string | StripeSubscriptionDiscount>;
}

export interface VoucherSummary {
  id: string;
  code: string;
  active: boolean;
  label: string;
  customerId: string | null;
  timesRedeemed: number;
  maxRedemptions: number | null;
  expiresAt: string | null;
  createdAt: string | null;
  appliedToSubscription: boolean;
}

function extractPromoCoupon(promo: StripePromotionCodeObj): StripeCouponObj | null {
  const c = promo.coupon ?? promo.promotion?.coupon ?? null;
  return c && typeof c === "object" ? c : null;
}

export function extractPromoCustomerId(promo: StripePromotionCodeObj): string | null {
  if (!promo.customer) return null;
  return typeof promo.customer === "string" ? promo.customer : promo.customer.id;
}

/**
 * Lightweight, Cloudflare Workers-native Stripe Billing client (zero Node-only SDK deps).
 * Uses Stripe's form-encoded REST API over standard `fetch`.
 */
export function createStripeBillingClient(config: StripeBillingConfig) {
  const apiBase = (config.apiBaseUrl ?? "https://api.stripe.com").replace(/\/+$/, "");
  const fetcher = config.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));

  const request = async <T>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    params?: Record<string, string | string[]>,
  ): Promise<T> => {
    const search = new URLSearchParams();
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (Array.isArray(v)) {
          for (const item of v) search.append(k, item);
        } else {
          search.append(k, v);
        }
      }
    }
    const url =
      method === "GET" && search.size > 0
        ? `${apiBase}${path}?${search.toString()}`
        : `${apiBase}${path}`;
    const res = await fetcher(url, {
      method,
      headers: {
        authorization: `Bearer ${config.secretKey}`,
        ...(method === "POST" ? { "content-type": "application/x-www-form-urlencoded" } : {}),
      },
      ...(method === "POST" ? { body: search.toString() } : {}),
    });
    const data = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
    if (!res.ok) {
      throw new Error(data.error?.message ?? `Stripe API ${method} ${path} failed (${res.status})`);
    }
    return data;
  };

  return {
    async createCheckoutSession(input: {
      orgId: string;
      plan: Exclude<PlanTier, "free">;
      seats: number;
      successUrl: string;
      cancelUrl: string;
      customerId?: string;
    }): Promise<{ sessionId: string; url: string }> {
      const priceId = config.priceIds[input.plan];
      if (!priceId) {
        throw new Error(`No Stripe price ID configured for plan "${input.plan}"`);
      }
      const params: Record<string, string> = {
        mode: "subscription",
        allow_promotion_codes: "true",
        "line_items[0][price]": priceId,
        "line_items[0][quantity]": String(Math.max(1, input.seats)),
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
        "metadata[orgId]": input.orgId,
        "metadata[plan]": input.plan,
        "metadata[seatLimit]": String(Math.max(1, input.seats)),
        "subscription_data[metadata][orgId]": input.orgId,
        "subscription_data[metadata][plan]": input.plan,
        "subscription_data[metadata][seatLimit]": String(Math.max(1, input.seats)),
      };
      if (input.customerId) params.customer = input.customerId;
      const res = await request<{ id: string; url: string }>(
        "POST",
        "/v1/checkout/sessions",
        params,
      );
      return { sessionId: res.id, url: res.url };
    },

    async createPortalSession(input: {
      customerId: string;
      returnUrl: string;
    }): Promise<{ url: string }> {
      const res = await request<{ url: string }>("POST", "/v1/billing_portal/sessions", {
        customer: input.customerId,
        return_url: input.returnUrl,
      });
      return { url: res.url };
    },

    async createCustomer(input: {
      orgId: string;
      name: string;
      email?: string;
    }): Promise<{ id: string }> {
      const params: Record<string, string> = {
        name: input.name,
        "metadata[orgId]": input.orgId,
      };
      if (input.email) params.email = input.email;
      return request<{ id: string }>("POST", "/v1/customers", params);
    },

    async createVoucher(
      input: VoucherInput & {
        code: string;
        maxRedemptions: number;
        customerId?: string;
        expiresAtUnix?: number;
      },
    ): Promise<{ code: string; couponId: string; promotionCodeId: string; label: string }> {
      const couponParams = buildCouponParams(input);
      const coupon = await request<StripeCouponObj>("POST", "/v1/coupons", couponParams);
      try {
        const promoParams: Record<string, string> = {
          "promotion[type]": "coupon",
          "promotion[coupon]": coupon.id,
          code: input.code,
          max_redemptions: String(input.maxRedemptions),
        };
        if (input.customerId) promoParams.customer = input.customerId;
        if (input.expiresAtUnix) promoParams.expires_at = String(input.expiresAtUnix);
        const promo = await request<StripePromotionCodeObj>(
          "POST",
          "/v1/promotion_codes",
          promoParams,
        );
        return {
          code: promo.code,
          couponId: coupon.id,
          promotionCodeId: promo.id,
          label: describeDiscount(coupon),
        };
      } catch (err) {
        // Roll back the unused coupon if promotion code creation fails (e.g. duplicate code).
        await request("DELETE", `/v1/coupons/${encodeURIComponent(coupon.id)}`).catch(() => {});
        throw err;
      }
    },

    async listPromotionCodes(input?: {
      customerId?: string;
      code?: string;
      active?: boolean;
      limit?: number;
    }): Promise<StripePromotionCodeObj[]> {
      const params: Record<string, string | string[]> = {
        limit: String(input?.limit ?? 50),
        "expand[]": ["data.promotion.coupon"],
      };
      if (input?.customerId) params.customer = input.customerId;
      if (input?.code) params.code = input.code;
      if (input?.active !== undefined) params.active = String(input.active);
      const res = await request<{ data: StripePromotionCodeObj[] }>(
        "GET",
        "/v1/promotion_codes",
        params,
      );
      return Array.isArray(res.data) ? res.data : [];
    },

    async retrievePromotionCode(promotionCodeId: string): Promise<StripePromotionCodeObj> {
      return request<StripePromotionCodeObj>(
        "GET",
        `/v1/promotion_codes/${encodeURIComponent(promotionCodeId)}`,
        { "expand[]": ["promotion.coupon"] },
      );
    },

    async deactivatePromotionCode(promotionCodeId: string): Promise<StripePromotionCodeObj> {
      return request<StripePromotionCodeObj>(
        "POST",
        `/v1/promotion_codes/${encodeURIComponent(promotionCodeId)}`,
        { active: "false" },
      );
    },

    async retrieveSubscription(subscriptionId: string): Promise<StripeSubscriptionObj> {
      return request<StripeSubscriptionObj>(
        "GET",
        `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`,
      );
    },

    async applyPromotionCodeToSubscription(
      subscriptionId: string,
      promotionCodeId: string,
    ): Promise<StripeSubscriptionObj> {
      return request<StripeSubscriptionObj>(
        "POST",
        `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`,
        { "discounts[0][promotion_code]": promotionCodeId },
      );
    },

    async removePromotionCodeFromSubscription(
      subscriptionId: string,
      promotionCodeId: string,
    ): Promise<{ removed: boolean }> {
      const sub = await request<StripeSubscriptionObj>(
        "GET",
        `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`,
      );
      const discounts = sub.discounts ?? [];
      const kept: string[] = [];
      let found = false;
      for (const d of discounts) {
        if (typeof d === "string") continue;
        const promoId =
          typeof d.promotion_code === "string" ? d.promotion_code : (d.promotion_code?.id ?? null);
        if (promoId === promotionCodeId) {
          found = true;
        } else {
          kept.push(d.id);
        }
      }
      if (!found) return { removed: false };
      if (kept.length === 0) {
        await request("POST", `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`, {
          discounts: "",
        });
      } else {
        const params: Record<string, string> = {};
        kept.forEach((id, i) => {
          params[`discounts[${i}][discount]`] = id;
        });
        await request("POST", `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`, params);
      }
      return { removed: true };
    },

    summarizePromotionCode(
      promo: StripePromotionCodeObj,
      appliedPromoIds: Set<string> = new Set(),
    ): VoucherSummary {
      const coupon = extractPromoCoupon(promo);
      return {
        id: promo.id,
        code: promo.code,
        active: promo.active,
        label: coupon ? describeDiscount(coupon) : "Discount voucher",
        customerId: extractPromoCustomerId(promo),
        timesRedeemed: promo.times_redeemed ?? 0,
        maxRedemptions: promo.max_redemptions ?? null,
        expiresAt: promo.expires_at ? new Date(promo.expires_at * 1000).toISOString() : null,
        createdAt: promo.created ? new Date(promo.created * 1000).toISOString() : null,
        appliedToSubscription: appliedPromoIds.has(promo.id),
      };
    },
  };
}

export type StripeBillingClient = ReturnType<typeof createStripeBillingClient>;

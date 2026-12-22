import type { PlanTier } from "./db/schema";

export interface StripeBillingConfig {
  secretKey: string;
  priceIds: Partial<Record<Exclude<PlanTier, "free">, string>>;
  apiBaseUrl?: string;
  fetchImpl?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

/**
 * Lightweight, Cloudflare Workers-native Stripe Billing client (zero Node-only SDK deps).
 * Uses Stripe's form-encoded REST API over standard `fetch`.
 */
export function createStripeBillingClient(config: StripeBillingConfig) {
  const apiBase = (config.apiBaseUrl ?? "https://api.stripe.com").replace(/\/+$/, "");
  const fetcher = config.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));

  const postForm = async <T>(path: string, params: Record<string, string>): Promise<T> => {
    const body = new URLSearchParams(params);
    const res = await fetcher(`${apiBase}${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.secretKey}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: body.toString(),
    });
    const data = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
    if (!res.ok) {
      throw new Error(data.error?.message ?? `Stripe API ${path} failed (${res.status})`);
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
      const res = await postForm<{ id: string; url: string }>("/v1/checkout/sessions", params);
      return { sessionId: res.id, url: res.url };
    },

    async createPortalSession(input: {
      customerId: string;
      returnUrl: string;
    }): Promise<{ url: string }> {
      const res = await postForm<{ url: string }>("/v1/billing_portal/sessions", {
        customer: input.customerId,
        return_url: input.returnUrl,
      });
      return { url: res.url };
    },
  };
}

export type StripeBillingClient = ReturnType<typeof createStripeBillingClient>;

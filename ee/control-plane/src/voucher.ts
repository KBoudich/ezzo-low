export type VoucherKind = "percent" | "amount";
export type VoucherDuration = "once" | "repeating" | "forever";

export interface VoucherInput {
  kind: VoucherKind;
  /** Percent (1 to 100) or an amount in EUR cents, depending on `kind`. */
  value: number;
  duration: VoucherDuration;
  /** Required when `duration` is `"repeating"`. */
  durationMonths?: number;
  name?: string;
}

// No 0, O, 1, I or L: a code read aloud or typed manually cannot be misread.
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** Workers-safe cryptographically random voucher code (e.g. `EZZO-7K4M9P2X`). */
export function generateVoucherCode(prefix = "EZZO"): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let suffix = "";
  for (let i = 0; i < 8; i++) {
    suffix += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length];
  }
  return `${prefix}-${suffix}`;
}

/** Stripe accepts letters, digits and dashes (4–40 chars). Returns null for anything else. */
export function normalizeVoucherCode(code: string): string | null {
  const trimmed = code.trim().toUpperCase();
  return /^[A-Z0-9-]{4,40}$/.test(trimmed) ? trimmed : null;
}

/** Builds Stripe `/v1/coupons` form parameters and validates constraints. */
export function buildCouponParams(input: VoucherInput): Record<string, string> {
  const months = input.durationMonths;
  if (input.duration === "repeating" && !(months && Number.isInteger(months) && months >= 1)) {
    throw new Error("A repeating voucher requires a positive integer number of months.");
  }
  const params: Record<string, string> = {
    duration: input.duration,
  };
  if (input.duration === "repeating" && months) {
    params.duration_in_months = String(months);
  }
  if (input.name?.trim()) {
    params.name = input.name.trim().slice(0, 40);
  }
  if (input.kind === "percent") {
    if (!Number.isFinite(input.value) || input.value <= 0 || input.value > 100) {
      throw new Error("Percent discount must be between 1 and 100.");
    }
    params.percent_off = String(input.value);
    return params;
  }
  if (!Number.isInteger(input.value) || input.value < 1) {
    throw new Error("Amount discount must be a positive integer number of cents.");
  }
  params.amount_off = String(input.value);
  params.currency = "eur";
  return params;
}

export interface PromoSnapshot {
  active: boolean;
  /** The Stripe customer the code is reserved for, or null when anyone may use it. */
  customerId: string | null;
  maxRedemptions: number | null;
  timesRedeemed: number;
  /** Unix seconds, or null. */
  expiresAt: number | null;
}

export type RedeemRefusal = "unknown" | "used_up" | "already_discounted";

export const REDEEM_MESSAGES: Record<RedeemRefusal, string> = {
  // Also used for a code reserved for another org, so codes cannot be probed.
  unknown: "This voucher code is invalid or no longer active.",
  used_up: "This voucher code has already reached its redemption limit.",
  already_discounted: "Your subscription already has an active discount applied.",
};

/**
 * Decides whether an org may apply a promotion code to its existing subscription.
 * Returns `null` when allowed; returns `"unknown"` for codes reserved for another customer.
 */
export function judgeRedemption(
  promo: PromoSnapshot,
  context: { customerId: string; hasDiscount: boolean; nowSeconds: number },
): RedeemRefusal | null {
  if (!promo.active) return "unknown";
  if (promo.expiresAt !== null && promo.expiresAt <= context.nowSeconds) return "unknown";
  if (promo.customerId !== null && promo.customerId !== context.customerId) return "unknown";
  if (promo.maxRedemptions !== null && promo.timesRedeemed >= promo.maxRedemptions) {
    return "used_up";
  }
  if (context.hasDiscount) return "already_discounted";
  return null;
}

/** Human-readable one-line summary of a Stripe coupon discount. */
export function describeDiscount(coupon: {
  percent_off?: number | null;
  amount_off?: number | null;
  currency?: string | null;
  duration: string;
  duration_in_months?: number | null;
}): string {
  const what =
    coupon.percent_off != null
      ? `${coupon.percent_off}% off`
      : `€${((coupon.amount_off ?? 0) / 100).toFixed(2)} off`;
  if (coupon.duration === "repeating" && coupon.duration_in_months) {
    return `${what} for ${coupon.duration_in_months} month${coupon.duration_in_months === 1 ? "" : "s"}`;
  }
  if (coupon.duration === "forever") return `${what} forever`;
  return `${what} (next invoice)`;
}

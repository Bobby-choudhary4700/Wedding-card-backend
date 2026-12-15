/**
 * What a design costs right now. The only place a discount is applied: the
 * catalog shows it and checkout charges it, so the two can't disagree.
 *
 * A discount is a whole percentage (1–90) off the price, rounded to the
 * nearest paisa. It's on from `discountStartsAt` (or straight away) until
 * just before `discountEndsAt` (or until an admin switches it off).
 */

/** Razorpay's smallest charge, ₹1. A discounted price may not go below it. */
export const MIN_CHARGE_IN_PAISE = 100;
export const MAX_DISCOUNT_PERCENT = 90;

export interface PricedTemplate {
  priceInPaise: number;
  discountPercent: number | null;
  discountStartsAt: Date | null;
  discountEndsAt: Date | null;
}

export interface EffectivePrice {
  /** What's charged now. */
  amountInPaise: number;
  /** Set while a discount is on. */
  discount: {
    /** The usual price, shown struck through. */
    listPriceInPaise: number;
    percent: number;
    /** When it ends, if it has an end. */
    endsAt: Date | null;
  } | null;
}

/** `percent` off `priceInPaise`, rounded to the nearest paisa. */
export function discountedAmount(
  priceInPaise: number,
  percent: number,
): number {
  return Math.round((priceInPaise * (100 - percent)) / 100);
}

/** Whether the discount is on at `now`. */
export function isDiscountActive(t: PricedTemplate, now: Date): boolean {
  if (t.discountPercent === null) return false;
  if (t.discountStartsAt && now < t.discountStartsAt) return false;
  if (t.discountEndsAt && now >= t.discountEndsAt) return false;
  return true;
}

/** A design's discount settings and what they mean now, for the admin. */
export interface DiscountView {
  discountPercent: number | null;
  discountStartsAt: string | null;
  discountEndsAt: string | null;
  /** What checkout charges right now. */
  currentPriceInPaise: number;
  /** "none", "scheduled" (starts later), "active" or "ended". */
  discountState: 'none' | 'scheduled' | 'active' | 'ended';
}

export function discountView(
  t: PricedTemplate,
  now: Date = new Date(),
): DiscountView {
  let discountState: DiscountView['discountState'] = 'none';
  if (t.discountPercent !== null) {
    if (isDiscountActive(t, now)) discountState = 'active';
    else if (t.discountStartsAt && now < t.discountStartsAt)
      discountState = 'scheduled';
    else discountState = 'ended';
  }
  return {
    discountPercent: t.discountPercent,
    discountStartsAt: t.discountStartsAt?.toISOString() ?? null,
    discountEndsAt: t.discountEndsAt?.toISOString() ?? null,
    currentPriceInPaise: effectivePrice(t, now).amountInPaise,
    discountState,
  };
}

export function effectivePrice(
  t: PricedTemplate,
  now: Date = new Date(),
): EffectivePrice {
  if (t.discountPercent === null || !isDiscountActive(t, now)) {
    return { amountInPaise: t.priceInPaise, discount: null };
  }
  return {
    amountInPaise: discountedAmount(t.priceInPaise, t.discountPercent),
    discount: {
      listPriceInPaise: t.priceInPaise,
      percent: t.discountPercent,
      endsAt: t.discountEndsAt,
    },
  };
}

import { describe, expect, it } from 'vitest';
import {
  discountedAmount,
  effectivePrice,
  isDiscountActive,
  type PricedTemplate,
} from './pricing.js';

const base: PricedTemplate = {
  priceInPaise: 99900,
  discountPercent: null,
  discountStartsAt: null,
  discountEndsAt: null,
};
const now = new Date('2026-12-20T10:00:00Z');
const hour = 60 * 60 * 1000;

describe('discountedAmount', () => {
  it('takes the percentage off, to the nearest paisa', () => {
    expect(discountedAmount(99900, 20)).toBe(79920);
    expect(discountedAmount(149900, 10)).toBe(134910);
    expect(discountedAmount(99950, 33)).toBe(66967); // 66966.5 rounds up
    expect(discountedAmount(100, 90)).toBe(10);
  });
});

describe('effectivePrice', () => {
  it('is the usual price without a discount', () => {
    expect(effectivePrice(base, now)).toEqual({
      amountInPaise: 99900,
      discount: null,
    });
  });

  it('applies a discount with no dates', () => {
    expect(effectivePrice({ ...base, discountPercent: 20 }, now)).toEqual({
      amountInPaise: 79920,
      discount: { listPriceInPaise: 99900, percent: 20, endsAt: null },
    });
  });

  it('respects the start and end of the window', () => {
    const endsAt = new Date(now.getTime() + hour);
    const t: PricedTemplate = {
      ...base,
      discountPercent: 25,
      discountStartsAt: new Date(now.getTime() - hour),
      discountEndsAt: endsAt,
    };
    expect(effectivePrice(t, now)).toEqual({
      amountInPaise: 74925,
      discount: { listPriceInPaise: 99900, percent: 25, endsAt },
    });
    // Not yet started.
    expect(
      isDiscountActive(
        { ...t, discountStartsAt: new Date(now.getTime() + 1) },
        now,
      ),
    ).toBe(false);
    // Ends exactly now: already over.
    expect(isDiscountActive({ ...t, discountEndsAt: now }, now)).toBe(false);
    expect(
      effectivePrice({ ...t, discountEndsAt: now }, now).amountInPaise,
    ).toBe(99900);
    // Starts exactly now: on.
    expect(isDiscountActive({ ...t, discountStartsAt: now }, now)).toBe(true);
  });
});

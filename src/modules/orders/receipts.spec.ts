import { describe, expect, it } from 'vitest';
import {
  describePaymentMethod,
  financialYearOf,
  formatReceiptNumber,
} from './receipts.js';

describe('financialYearOf', () => {
  it('runs April to March', () => {
    expect(financialYearOf(new Date('2026-12-10T10:00:00Z'))).toBe('2026-27');
    expect(financialYearOf(new Date('2027-02-01T10:00:00Z'))).toBe('2026-27');
    expect(financialYearOf(new Date('2027-04-02T10:00:00Z'))).toBe('2027-28');
  });

  it('uses Indian time at the year boundary', () => {
    // 31 March 19:00 UTC is 1 April 00:30 IST: already the new year.
    expect(financialYearOf(new Date('2027-03-31T19:00:00Z'))).toBe('2027-28');
    expect(financialYearOf(new Date('2027-03-31T18:00:00Z'))).toBe('2026-27');
  });

  it('wraps the century', () => {
    expect(financialYearOf(new Date('2099-06-01T00:00:00Z'))).toBe('2099-00');
  });
});

describe('formatReceiptNumber', () => {
  it('pads to six digits', () => {
    expect(formatReceiptNumber('2026-27', 123)).toBe('WC-2026-27-000123');
  });
});

describe('describePaymentMethod', () => {
  it('labels each method without sensitive details', () => {
    expect(describePaymentMethod({ method: 'upi' })).toBe('UPI');
    expect(describePaymentMethod({ method: 'netbanking', bank: 'HDFC' })).toBe(
      'Netbanking · HDFC',
    );
    expect(describePaymentMethod({ method: 'wallet', wallet: 'paytm' })).toBe(
      'Wallet · Paytm',
    );
    expect(
      describePaymentMethod({
        method: 'card',
        card: { network: 'Visa', last4: '1111' },
      }),
    ).toBe('Card · Visa •••• 1111');
    expect(describePaymentMethod({ method: 'card' })).toBe('Card');
    expect(describePaymentMethod({ method: 'paylater' })).toBe('Paylater');
    expect(describePaymentMethod({})).toBeNull();
  });

  it('ignores a malformed last4', () => {
    expect(
      describePaymentMethod({
        method: 'card',
        card: { network: 'Visa', last4: '4111111111111111' },
      }),
    ).toBe('Card · Visa');
  });
});

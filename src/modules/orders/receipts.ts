/**
 * Receipt numbers: "WC-<financial year>-<6 digits>", e.g. "WC-2026-27-000123".
 * India's financial year runs April to March; the date is taken in IST, so a
 * payment at 00:30 IST on 1 April belongs to the new year. Numbers come from
 * `ReceiptCounter`, incremented in the transaction that marks the order paid.
 */

import type { GatewayPayment } from '../payments/razorpay.gateway.js';

const IST_PARTS = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: 'numeric',
});

/** "2026-27" for any date from 1 April 2026 to 31 March 2027 (IST). */
export function financialYearOf(date: Date): string {
  const parts = IST_PARTS.formatToParts(date);
  const year = Number(parts.find((p) => p.type === 'year')?.value);
  const month = Number(parts.find((p) => p.type === 'month')?.value);
  const start = month >= 4 ? year : year - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

export function formatReceiptNumber(period: string, n: number): string {
  return `WC-${period}-${String(n).padStart(6, '0')}`;
}

/**
 * A short, non-sensitive label: "UPI", "Netbanking · HDFC", "Wallet ·
 * Paytm", "Card · Visa •••• 1111". Never the UPI id or a full card number.
 */
export function describePaymentMethod(p: GatewayPayment): string | null {
  switch (p.method) {
    case 'upi':
      return 'UPI';
    case 'netbanking':
      return p.bank ? `Netbanking · ${p.bank}` : 'Netbanking';
    case 'wallet':
      return p.wallet ? `Wallet · ${capitalise(p.wallet)}` : 'Wallet';
    case 'card':
    case 'emi': {
      const label = p.method === 'emi' ? 'EMI' : 'Card';
      const network = p.card?.network ?? '';
      const last4 = /^\d{4}$/.test(p.card?.last4 ?? '') ? p.card?.last4 : null;
      return [
        label,
        [network, last4 ? `•••• ${last4}` : ''].filter(Boolean).join(' '),
      ]
        .filter(Boolean)
        .join(' · ');
    }
    case undefined:
    case null:
    case '':
      return null;
    default:
      return capitalise(p.method);
  }
}

function capitalise(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

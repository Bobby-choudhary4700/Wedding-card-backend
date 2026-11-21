import { createHmac } from 'node:crypto';
import { safeEqual } from '../../common/crypto.js';

/**
 * Razorpay signature checks.
 * - Checkout success: HMAC-SHA256(`${order_id}|${payment_id}`, key_secret), hex.
 *   https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/build-integration/#verify-payment-signature
 * - Webhooks: HMAC-SHA256(raw request body, webhook_secret), hex, in X-Razorpay-Signature.
 *   https://razorpay.com/docs/webhooks/validate-test/
 */

function hmacHex(payload: string | Buffer, secret: string): string {
  return createHmac('sha256', secret).update(payload).digest('hex');
}

export function isValidPaymentSignature(params: {
  razorpayOrderId: string;
  razorpayPaymentId: string;
  signature: string;
  keySecret: string;
}): boolean {
  const expected = hmacHex(
    `${params.razorpayOrderId}|${params.razorpayPaymentId}`,
    params.keySecret,
  );
  return safeEqual(expected, params.signature);
}

export function isValidWebhookSignature(params: {
  rawBody: Buffer;
  signature: string;
  webhookSecret: string;
}): boolean {
  return safeEqual(
    hmacHex(params.rawBody, params.webhookSecret),
    params.signature,
  );
}

/** For tests and local tooling: produce the signature Razorpay would send. */
export function signForTest(payload: string | Buffer, secret: string): string {
  return hmacHex(payload, secret);
}

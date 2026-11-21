import {
  isValidPaymentSignature,
  isValidWebhookSignature,
  signForTest,
} from './signatures.js';

describe('Razorpay signatures', () => {
  const keySecret = 'key_secret_123';
  const sig = signForTest('order_ABC|pay_XYZ', keySecret);

  it('accepts a correct payment signature', () => {
    expect(
      isValidPaymentSignature({
        razorpayOrderId: 'order_ABC',
        razorpayPaymentId: 'pay_XYZ',
        signature: sig,
        keySecret,
      }),
    ).toBe(true);
  });

  it.each([
    ['another order', { razorpayOrderId: 'order_OTHER' }],
    ['another payment', { razorpayPaymentId: 'pay_OTHER' }],
    ['another secret', { keySecret: 'wrong' }],
    [
      'a tampered signature',
      { signature: sig.replace(/^./, sig[0] === 'a' ? 'b' : 'a') },
    ],
    ['an empty signature', { signature: '' }],
  ])('rejects %s', (_label, override) => {
    expect(
      isValidPaymentSignature({
        razorpayOrderId: 'order_ABC',
        razorpayPaymentId: 'pay_XYZ',
        signature: sig,
        keySecret,
        ...override,
      }),
    ).toBe(false);
  });

  it('checks webhook signatures over the exact raw bytes', () => {
    const body = Buffer.from('{"event":"payment.captured","x":1}');
    const signature = signForTest(body, 'whsec');
    expect(
      isValidWebhookSignature({
        rawBody: body,
        signature,
        webhookSecret: 'whsec',
      }),
    ).toBe(true);
    // Re-serialised JSON (different whitespace) must not pass.
    const reserialised = Buffer.from('{"event": "payment.captured", "x": 1}');
    expect(
      isValidWebhookSignature({
        rawBody: reserialised,
        signature,
        webhookSecret: 'whsec',
      }),
    ).toBe(false);
  });
});

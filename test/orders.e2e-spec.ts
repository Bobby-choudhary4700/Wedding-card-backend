import request from 'supertest';
import { signForTest } from '../src/modules/payments/signatures.js';
import {
  createTestApp,
  deleteTestUsers,
  parseSetCookies,
  testEmail,
  type TestApp,
} from './utils/test-app.js';
import { templateHtml } from './utils/test-template.js';

const KEY_SECRET = 'e2e_key_secret';
const WEBHOOK_SECRET = 'e2e_webhook_secret';
const TPL = 'e2e-tpl-ord';
const PRICE = 129900;

const schema = {
  version: 1,
  sections: [
    {
      id: 'couple',
      label: 'Couple',
      fields: [
        { key: 'brideName', type: 'text', label: 'Bride', required: true },
      ],
    },
  ],
};

let paymentCounter = 0;
const paymentId = () => `pay_e2e${Date.now().toString(36)}${paymentCounter++}`;
const sign = (orderId: string, payId: string) =>
  signForTest(`${orderId}|${payId}`, KEY_SECRET);

describe('Orders & payments (e2e)', () => {
  let t: TestApp;
  const http = () => request(t.app.getHttpServer());

  async function signUp(label: string) {
    const res = await http()
      .post('/v1/auth/register')
      .set(
        'X-Forwarded-For',
        `198.51.100.${Math.floor(Math.random() * 250) + 1}`,
      )
      .send({
        name: 'Priya',
        email: testEmail(label),
        password: 'correct horse battery',
      })
      .expect(201);
    return Object.entries(parseSetCookies(res.headers['set-cookie']))
      .map(([k, { value }]) => `${k}=${encodeURIComponent(value)}`)
      .join('; ');
  }

  async function checkout(cookies: string) {
    const res = await http()
      .post('/v1/orders')
      .set('Cookie', cookies)
      // Own client IP per checkout, so the suite stays under the per-IP order limit.
      .set(
        'X-Forwarded-For',
        `203.0.113.${Math.floor(Math.random() * 250) + 1}`,
      )
      .send({ templateSlug: TPL })
      .expect(201);
    return res.body as { orderId: string; razorpayOrderId: string };
  }

  function webhook(
    body: object,
    opts: { eventId?: string; secret?: string } = {},
  ) {
    const raw = JSON.stringify(body);
    return http()
      .post('/v1/webhooks/razorpay')
      .set('content-type', 'application/json')
      .set(
        'x-razorpay-signature',
        signForTest(raw, opts.secret ?? WEBHOOK_SECRET),
      )
      .set(
        'x-razorpay-event-id',
        opts.eventId ?? `evt_e2e_${Math.random().toString(36).slice(2)}`,
      )
      .send(raw);
  }

  const captured = (
    razorpayOrderId: string,
    amount = PRICE,
    id = paymentId(),
  ) => ({
    event: 'payment.captured',
    payload: {
      payment: {
        entity: {
          id,
          order_id: razorpayOrderId,
          amount,
          currency: 'INR',
          status: 'captured',
        },
      },
    },
  });

  beforeAll(async () => {
    t = await createTestApp();
    await t.prisma.template.deleteMany({ where: { slug: TPL } });
    await t.prisma.template.create({
      data: {
        slug: TPL,
        html: templateHtml({ schema, defaultData: { brideName: 'Sample' } }),
        name: 'E2E Order Design',
        description: 'Used by the orders e2e tests',
        category: 'minimal',
        tags: [],
        priceInPaise: PRICE,
        schema,
        defaultData: { brideName: 'Sample' },
      },
    });
  });

  afterAll(async () => {
    await deleteTestUsers(t.prisma);
    await t.prisma.template.deleteMany({ where: { slug: TPL } });
    await t.prisma.webhookEvent.deleteMany({
      where: { id: { startsWith: 'evt_e2e_' } },
    });
    await t.app.close();
  });

  describe('creating an order', () => {
    it('requires sign-in', () =>
      http().post('/v1/orders').send({ templateSlug: TPL }).expect(401));

    it('uses the price from the database, never from the client', async () => {
      const cookies = await signUp('price');
      const res = await http()
        .post('/v1/orders')
        .set('Cookie', cookies)
        .send({ templateSlug: TPL, amountInPaise: 1, amount: 1 })
        .expect(201);
      expect(res.body).toMatchObject({
        amountInPaise: PRICE,
        currency: 'INR',
        keyId: 'rzp_test_e2e',
        template: { slug: TPL, name: 'E2E Order Design' },
        prefill: { name: 'Priya' },
      });
      expect(res.body.razorpayOrderId).toMatch(/^order_/);
      expect(t.gateway.created.at(-1)).toMatchObject({
        amountInPaise: PRICE,
        currency: 'INR',
      });
    });

    it('reuses an unpaid order instead of creating a new Razorpay order each time', async () => {
      const cookies = await signUp('reuse');
      const before = t.gateway.created.length;
      const first = await checkout(cookies);
      const second = await checkout(cookies);
      expect(second.razorpayOrderId).toBe(first.razorpayOrderId);
      expect(t.gateway.created.length).toBe(before + 1);
    });

    it('404s for unknown or inactive designs', async () => {
      const cookies = await signUp('unknown');
      const res = await http()
        .post('/v1/orders')
        .set('Cookie', cookies)
        .send({ templateSlug: 'no-such-design' })
        .expect(404);
      expect(res.body.error.code).toBe('TEMPLATE_NOT_FOUND');
    });

    it('answers 503 PAYMENTS_UNAVAILABLE when Razorpay is not configured', async () => {
      const cookies = await signUp('disabled');
      t.gateway.enabled = false;
      try {
        const res = await http()
          .post('/v1/orders')
          .set('Cookie', cookies)
          .send({ templateSlug: TPL })
          .expect(503);
        expect(res.body.error.code).toBe('PAYMENTS_UNAVAILABLE');
      } finally {
        t.gateway.enabled = true;
      }
    });
  });

  describe('verifying a payment', () => {
    it('rejects a bad signature and leaves the order unpaid', async () => {
      const cookies = await signUp('badsig');
      const { razorpayOrderId, orderId } = await checkout(cookies);
      const res = await http()
        .post('/v1/orders/verify')
        .set('Cookie', cookies)
        .send({
          razorpayOrderId,
          razorpayPaymentId: paymentId(),
          razorpaySignature: 'a'.repeat(64),
        })
        .expect(400);
      expect(res.body.error.code).toBe('INVALID_SIGNATURE');
      const order = await t.prisma.order.findUniqueOrThrow({
        where: { id: orderId },
      });
      expect(order.status).toBe('CREATED');
    });

    it('marks the order paid, creates one invitation with sample content and emails a receipt', async () => {
      const cookies = await signUp('paid');
      const { razorpayOrderId, orderId } = await checkout(cookies);
      const payId = paymentId();
      const body = {
        razorpayOrderId,
        razorpayPaymentId: payId,
        razorpaySignature: sign(razorpayOrderId, payId),
      };

      const res = await http()
        .post('/v1/orders/verify')
        .set('Cookie', cookies)
        .send(body)
        .expect(200);
      expect(res.body).toEqual({
        orderId,
        status: 'PAID',
        invitationId: expect.any(String),
      });

      // Retrying (a double click, or a page reload) returns the same invitation.
      const again = await http()
        .post('/v1/orders/verify')
        .set('Cookie', cookies)
        .send(body)
        .expect(200);
      expect(again.body.invitationId).toBe(res.body.invitationId);

      const inv = await http()
        .get(`/v1/invitations/${res.body.invitationId}`)
        .set('Cookie', cookies)
        .expect(200);
      expect(inv.body).toMatchObject({
        status: 'DRAFT',
        title: 'E2E Order Design invitation',
        data: { brideName: 'Sample' },
        template: { slug: TPL },
      });
      expect(inv.body.slug).toMatch(new RegExp(`^${TPL}-[a-z0-9]{8}$`));

      const orders = await http()
        .get('/v1/orders')
        .set('Cookie', cookies)
        .expect(200);
      expect(orders.body[0]).toMatchObject({
        id: orderId,
        status: 'PAID',
        amountInPaise: PRICE,
        invitationId: res.body.invitationId,
      });

      // The receipt is sent asynchronously: wait for it rather than for a
      // fixed delay, which was flaky on a busy machine.
      await vi.waitFor(
        () =>
          expect(t.mail.sent.at(-1)?.subject).toMatch(
            /Payment received: your E2E Order Design invitation/,
          ),
        { timeout: 3000, interval: 50 },
      );
    });

    it('creates exactly one invitation under concurrent verifies', async () => {
      const cookies = await signUp('race');
      const { razorpayOrderId, orderId } = await checkout(cookies);
      const payId = paymentId();
      const body = {
        razorpayOrderId,
        razorpayPaymentId: payId,
        razorpaySignature: sign(razorpayOrderId, payId),
      };
      const results = await Promise.all(
        Array.from({ length: 6 }, () =>
          http().post('/v1/orders/verify').set('Cookie', cookies).send(body),
        ),
      );
      expect(results.map((r) => r.status)).toEqual([
        200, 200, 200, 200, 200, 200,
      ]);
      expect(new Set(results.map((r) => r.body.invitationId)).size).toBe(1);
      expect(await t.prisma.invitation.count({ where: { orderId } })).toBe(1);
    });

    it("can't verify someone else's order", async () => {
      const owner = await signUp('owner');
      const intruder = await signUp('intruder');
      const { razorpayOrderId } = await checkout(owner);
      const payId = paymentId();
      const res = await http()
        .post('/v1/orders/verify')
        .set('Cookie', intruder)
        .send({
          razorpayOrderId,
          razorpayPaymentId: payId,
          razorpaySignature: sign(razorpayOrderId, payId),
        })
        .expect(404);
      expect(res.body.error.code).toBe('ORDER_NOT_FOUND');
    });

    it("hides other users' invitations and orders", async () => {
      const owner = await signUp('own2');
      const other = await signUp('other2');
      const { razorpayOrderId, orderId } = await checkout(owner);
      const payId = paymentId();
      const { body } = await http()
        .post('/v1/orders/verify')
        .set('Cookie', owner)
        .send({
          razorpayOrderId,
          razorpayPaymentId: payId,
          razorpaySignature: sign(razorpayOrderId, payId),
        })
        .expect(200);
      await http()
        .get(`/v1/invitations/${body.invitationId}`)
        .set('Cookie', other)
        .expect(404);
      await http()
        .get(`/v1/orders/${orderId}`)
        .set('Cookie', other)
        .expect(404);
      const list = await http()
        .get('/v1/invitations')
        .set('Cookie', other)
        .expect(200);
      expect(list.body).toEqual([]);
    });
  });

  describe('receipts', () => {
    const RECEIPT = /^WC-\d{4}-\d{2}-\d{6}$/;

    async function pay(cookies: string) {
      const { razorpayOrderId, orderId } = await checkout(cookies);
      const payId = paymentId();
      await http()
        .post('/v1/orders/verify')
        .set('Cookie', cookies)
        .send({
          razorpayOrderId,
          razorpayPaymentId: payId,
          razorpaySignature: sign(razorpayOrderId, payId),
        })
        .expect(200);
      return { orderId, payId };
    }

    /** The payment method is fetched after the payment, asynchronously. */
    async function receiptOf(cookies: string, orderId: string) {
      for (let i = 0; i < 20; i++) {
        const res = await http()
          .get(`/v1/orders/${orderId}`)
          .set('Cookie', cookies)
          .expect(200);
        if (res.body.paymentMethod || i === 19) return res.body;
        await new Promise((r) => setTimeout(r, 50));
      }
    }

    it('gives a paid order a receipt number, the payment method and the customer', async () => {
      const cookies = await signUp('receipt');
      await http()
        .patch('/v1/users/me')
        .set('Cookie', cookies)
        .send({ phone: '9876543210' })
        .expect(200);
      const { orderId, payId } = await pay(cookies);

      const receipt = await receiptOf(cookies, orderId);
      expect(receipt).toMatchObject({
        id: orderId,
        status: 'PAID',
        amountInPaise: PRICE,
        paymentMethod: 'Card · Visa •••• 1111',
        razorpayPaymentId: payId,
        customer: { name: 'Priya', phone: '9876543210' },
      });
      expect(receipt.receiptNumber).toMatch(RECEIPT);

      const list = await http()
        .get('/v1/orders')
        .set('Cookie', cookies)
        .expect(200);
      expect(list.body[0].receiptNumber).toBe(receipt.receiptNumber);

      // The payment email links to it.
      await new Promise((r) => setTimeout(r, 300));
      const mail = t.mail.sent.find((m) =>
        m.text.includes(`/dashboard/orders/${orderId}`),
      );
      expect(mail?.subject).toMatch(/Payment received/);
    });

    it('pre-fills the phone number at checkout', async () => {
      const cookies = await signUp('prefill');
      await http()
        .patch('/v1/users/me')
        .set('Cookie', cookies)
        .send({ phone: '9876543210' })
        .expect(200);
      const res = await http()
        .post('/v1/orders')
        .set('Cookie', cookies)
        .set(
          'X-Forwarded-For',
          `203.0.113.${Math.floor(Math.random() * 250) + 1}`,
        )
        .send({ templateSlug: TPL })
        .expect(201);
      expect(res.body.prefill).toMatchObject({ contact: '+919876543210' });
    });

    it('numbers concurrent payments without duplicates or gaps', async () => {
      const buyers = await Promise.all(
        Array.from({ length: 5 }, (_, i) => signUp(`receipt-race-${i}`)),
      );
      const paid = await Promise.all(buyers.map((c) => pay(c)));
      const orders = await t.prisma.order.findMany({
        where: { id: { in: paid.map((p) => p.orderId) } },
        select: { receiptNumber: true },
      });
      const numbers = orders
        .map((o) => Number(o.receiptNumber!.slice(-6)))
        .sort((a, b) => a - b);
      expect(new Set(numbers).size).toBe(5);
      // Consecutive, unless another suite paid at the same moment.
      expect(numbers[4] - numbers[0]).toBeLessThan(5 + 20);
      for (const o of orders) expect(o.receiptNumber).toMatch(RECEIPT);
    });

    it('still has a receipt when Razorpay cannot tell the payment method', async () => {
      const cookies = await signUp('receipt-nomethod');
      t.gateway.payment = null;
      try {
        const { orderId } = await pay(cookies);
        await new Promise((r) => setTimeout(r, 200));
        const res = await http()
          .get(`/v1/orders/${orderId}`)
          .set('Cookie', cookies)
          .expect(200);
        expect(res.body.paymentMethod).toBeNull();
        expect(res.body.receiptNumber).toMatch(RECEIPT);
      } finally {
        t.gateway.payment = {
          method: 'card',
          card: { network: 'Visa', last4: '1111' },
        };
      }
    });

    it('leaves unpaid orders without a number', async () => {
      const cookies = await signUp('receipt-unpaid');
      const { orderId } = await checkout(cookies);
      const res = await http()
        .get(`/v1/orders/${orderId}`)
        .set('Cookie', cookies)
        .expect(200);
      expect(res.body).toMatchObject({
        status: 'CREATED',
        receiptNumber: null,
      });
    });
  });

  describe('Razorpay webhook', () => {
    it('rejects an invalid signature', async () => {
      const res = await webhook(captured('order_whatever'), {
        secret: 'wrong',
      }).expect(400);
      expect(res.body.error.code).toBe('INVALID_SIGNATURE');
    });

    it('fulfils a paid order when the browser never called verify', async () => {
      const cookies = await signUp('hook');
      const { razorpayOrderId, orderId } = await checkout(cookies);
      const res = await webhook(captured(razorpayOrderId)).expect(200);
      expect(res.body).toEqual({ received: true, result: 'fulfilled' });
      const order = await t.prisma.order.findUniqueOrThrow({
        where: { id: orderId },
        include: { invitation: true },
      });
      expect(order.status).toBe('PAID');
      expect(order.invitation).not.toBeNull();
    });

    it('treats a redelivered event as a no-op, and a second event for the same payment as already paid', async () => {
      const cookies = await signUp('dup');
      const { razorpayOrderId, orderId } = await checkout(cookies);
      const event = captured(razorpayOrderId);
      const first = await webhook(event, {
        eventId: `evt_e2e_dup_${orderId}`,
      }).expect(200);
      const redelivery = await webhook(event, {
        eventId: `evt_e2e_dup_${orderId}`,
      }).expect(200);
      const orderPaid = await webhook({ ...event, event: 'order.paid' }).expect(
        200,
      );
      expect([
        first.body.result,
        redelivery.body.result,
        orderPaid.body.result,
      ]).toEqual(['fulfilled', 'duplicate', 'already-paid']);
      expect(await t.prisma.invitation.count({ where: { orderId } })).toBe(1);
    });

    it('does not fulfil when the paid amount differs from the order', async () => {
      const cookies = await signUp('mismatch');
      const { razorpayOrderId, orderId } = await checkout(cookies);
      const res = await webhook(captured(razorpayOrderId, 100)).expect(200);
      expect(res.body.result).toBe('amount-mismatch');
      const order = await t.prisma.order.findUniqueOrThrow({
        where: { id: orderId },
      });
      expect(order.status).toBe('CREATED');
    });

    it('acknowledges unrelated events and unknown orders without failing', async () => {
      expect(
        (await webhook({ event: 'refund.created', payload: {} }).expect(200))
          .body.result,
      ).toBe('ignored');
      expect(
        (await webhook(captured('order_doesnotexist01')).expect(200)).body
          .result,
      ).toBe('unknown-order');
    });
  });
});

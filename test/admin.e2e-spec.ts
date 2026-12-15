import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { MaintenanceService } from '../src/modules/maintenance/maintenance.service.js';
import { signForTest } from '../src/modules/payments/signatures.js';
import { syncTemplates } from '../src/modules/templates/template-sync.js';
import {
  createTestApp,
  deleteTestUsers,
  parseSetCookies,
  testEmail,
  type TestApp,
} from './utils/test-app.js';
import { templateHtml } from './utils/test-template.js';

const WEBHOOK_SECRET = 'e2e_webhook_secret';
const TPL = 'e2e-tpl-admin';
const PRICE = 149900;
const PASSWORD = 'correct horse battery';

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

let counter = 0;
const unique = (prefix: string) =>
  `${prefix}${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const randomIp = () =>
  `198.18.${counter % 250}.${Math.floor(Math.random() * 250) + 1}`;

describe('Admin dashboard API (e2e)', () => {
  let t: TestApp;
  let templateId: string;
  let admin: { id: string; cookies: string };
  /** Accounts this suite deleted (anonymised, so no longer @e2e.test). */
  const anonymisedIds: string[] = [];
  const http = () => request(t.app.getHttpServer());
  const uploadsDir = path.resolve(
    process.env.LOCAL_UPLOADS_DIR ?? 'uploads-e2e',
  );

  const cookiesFrom = (res: request.Response) =>
    Object.entries(parseSetCookies(res.headers['set-cookie']))
      .map(([k, { value }]) => `${k}=${encodeURIComponent(value)}`)
      .join('; ');

  async function signUp(label: string) {
    const email = testEmail(label);
    const res = await http()
      .post('/v1/auth/register')
      .set('X-Forwarded-For', randomIp())
      .send({ name: 'Priya', email, password: PASSWORD })
      .expect(201);
    return { id: res.body.user.id as string, email, cookies: cookiesFrom(res) };
  }

  /** The role lives in the access token, so promote first, then sign in. */
  async function signUpAdmin(label: string) {
    const user = await signUp(label);
    await t.prisma.user.update({
      where: { id: user.id },
      data: { role: 'ADMIN' },
    });
    const res = await http()
      .post('/v1/auth/login')
      .set('X-Forwarded-For', randomIp())
      .send({ email: user.email, password: PASSWORD })
      .expect(200);
    return { id: user.id, cookies: cookiesFrom(res) };
  }

  /** A paid order with its invitation and one stored photo. */
  async function paidOrder(userId: string) {
    const order = await t.prisma.order.create({
      data: {
        userId,
        templateId,
        amountInPaise: PRICE,
        status: 'PAID',
        paidAt: new Date(),
        razorpayOrderId: unique('order_adm'),
        razorpayPaymentId: unique('pay_adm'),
      },
    });
    const invitation = await t.prisma.invitation.create({
      data: {
        userId,
        templateId,
        orderId: order.id,
        slug: unique('adm-'),
        title: 'Admin test',
        data: { brideName: 'Priya' },
      },
    });
    const key = `users/${userId}/invitations/${invitation.id}/${unique('p')}.webp`;
    const file = path.join(uploadsDir, key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, 'x');
    await t.prisma.media.create({
      data: {
        userId,
        invitationId: invitation.id,
        key,
        mimeType: 'image/webp',
        sizeBytes: 1,
        confirmedAt: new Date(),
      },
    });
    return { order, invitation, file };
  }

  const exists = (file: string) =>
    stat(file).then(
      () => true,
      () => false,
    );

  function webhook(body: object) {
    const raw = JSON.stringify(body);
    return http()
      .post('/v1/webhooks/razorpay')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', signForTest(raw, WEBHOOK_SECRET))
      .set('x-razorpay-event-id', unique('evt_e2e_adm'))
      .send(raw);
  }

  const refundEvent = (
    event: string,
    order: { razorpayOrderId: string; razorpayPaymentId: string | null },
    amountRefunded: number,
  ) => ({
    event,
    payload: {
      payment: {
        entity: {
          id: order.razorpayPaymentId,
          order_id: order.razorpayOrderId,
          amount: PRICE,
          currency: 'INR',
          status: amountRefunded >= PRICE ? 'refunded' : 'captured',
          amount_refunded: amountRefunded,
          refund_status: amountRefunded >= PRICE ? 'full' : 'partial',
        },
      },
      refund: {
        entity: {
          id: unique('rfnd_dash'),
          payment_id: order.razorpayPaymentId,
          amount: amountRefunded,
          status: event === 'refund.failed' ? 'failed' : 'processed',
        },
      },
    },
  });

  beforeAll(async () => {
    t = await createTestApp();
    await t.prisma.template.deleteMany({ where: { slug: TPL } });
    const template = await t.prisma.template.create({
      data: {
        slug: TPL,
        html: templateHtml({ schema, defaultData: { brideName: 'Sample' } }),
        name: 'E2E Admin Design',
        description: 'Used by the admin e2e tests',
        category: 'minimal',
        tags: [],
        priceInPaise: PRICE,
        schema,
        defaultData: { brideName: 'Sample' },
      },
    });
    templateId = template.id;
    admin = await signUpAdmin('admin');
  });

  afterAll(async () => {
    await deleteTestUsers(t.prisma);
    // Only the accounts this suite anonymised; never other deleted accounts.
    await t.prisma.order.deleteMany({
      where: { userId: { in: anonymisedIds } },
    });
    await t.prisma.user.deleteMany({ where: { id: { in: anonymisedIds } } });
    await t.prisma.template.deleteMany({ where: { slug: TPL } });
    await t.prisma.webhookEvent.deleteMany({
      where: { id: { startsWith: 'evt_e2e_adm' } },
    });
    await rm(uploadsDir, { recursive: true, force: true });
    await t.app.close();
  });

  describe('access', () => {
    it('requires sign-in and the ADMIN role', async () => {
      await http().get('/v1/admin/stats').expect(401);
      const customer = await signUp('not-admin');
      const res = await http()
        .get('/v1/admin/stats')
        .set('Cookie', customer.cookies)
        .expect(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
      await http()
        .get('/v1/admin/stats')
        .set('Cookie', admin.cookies)
        .expect(200);
    });

    it('never lets responses be cached', async () => {
      const res = await http()
        .get('/v1/admin/orders')
        .set('Cookie', admin.cookies)
        .expect(200);
      expect(res.headers['cache-control']).toBe('no-store');
    });
  });

  describe('refunds', () => {
    it('refunds through Razorpay once, deletes the invitation and its photos, and emails the customer', async () => {
      const customer = await signUp('refund');
      const { order, invitation, file } = await paidOrder(customer.id);

      const first = await http()
        .post(`/v1/admin/orders/${order.id}/refund`)
        .set('Cookie', admin.cookies)
        .expect(200);
      expect(first.body).toMatchObject({
        id: order.id,
        status: 'REFUNDED',
        invitationId: null,
        refundedAt: expect.any(String),
      });

      const call = t.gateway.refundCalls.at(-1)!;
      expect(call).toMatchObject({
        paymentId: order.razorpayPaymentId,
        amountInPaise: PRICE,
        idempotencyKey: `wc-refund-${order.id}`,
      });

      const stored = await t.prisma.order.findUniqueOrThrow({
        where: { id: order.id },
      });
      expect(stored.razorpayRefundId).toMatch(/^rfnd_/);
      expect(stored.refundedById).toBe(admin.id);
      expect(
        await t.prisma.invitation.findUnique({ where: { id: invitation.id } }),
      ).toBeNull();
      expect(
        await t.prisma.media.count({ where: { invitationId: invitation.id } }),
      ).toBe(0);
      expect(await exists(file)).toBe(false);

      await vi.waitFor(() =>
        expect(
          t.mail.sent.some(
            (m) => m.to === customer.email && /refund/i.test(m.subject),
          ),
        ).toBe(true),
      );

      // A second click is a no-op: no new Razorpay call, same result.
      const callsBefore = t.gateway.refundCalls.length;
      const again = await http()
        .post(`/v1/admin/orders/${order.id}/refund`)
        .set('Cookie', admin.cookies)
        .expect(200);
      expect(again.body.status).toBe('REFUNDED');
      expect(t.gateway.refundCalls.length).toBe(callsBefore);

      // One log entry, from the refund that actually happened.
      const log = await t.prisma.adminAction.findMany({
        where: { targetType: 'ORDER', targetId: order.id },
      });
      expect(log).toEqual([
        expect.objectContaining({
          adminId: admin.id,
          action: 'order.refund',
          details: { amountInPaise: PRICE, refundId: stored.razorpayRefundId },
        }),
      ]);
    });

    it('refunds exactly once when two admins click at the same time', async () => {
      const customer = await signUp('refund-race');
      const { order } = await paidOrder(customer.id);
      const [a, b] = await Promise.all([
        http()
          .post(`/v1/admin/orders/${order.id}/refund`)
          .set('Cookie', admin.cookies),
        http()
          .post(`/v1/admin/orders/${order.id}/refund`)
          .set('Cookie', admin.cookies),
      ]);
      expect([a.status, b.status]).toEqual([200, 200]);
      const keys = t.gateway.refundCalls
        .filter((c) => c.idempotencyKey === `wc-refund-${order.id}`)
        .map((c) => c.idempotencyKey);
      // Both may reach Razorpay, but with one idempotency key: one refund.
      expect(new Set(keys).size).toBe(1);
      const stored = await t.prisma.order.findUniqueOrThrow({
        where: { id: order.id },
      });
      expect(stored.status).toBe('REFUNDED');
    });

    it('refuses to refund an unpaid order', async () => {
      const customer = await signUp('refund-unpaid');
      const order = await t.prisma.order.create({
        data: {
          userId: customer.id,
          templateId,
          amountInPaise: PRICE,
          razorpayOrderId: unique('order_adm'),
        },
      });
      const res = await http()
        .post(`/v1/admin/orders/${order.id}/refund`)
        .set('Cookie', admin.cookies)
        .expect(409);
      expect(res.body.error.code).toBe('ORDER_NOT_REFUNDABLE');
    });

    it('completes a refund made in the Razorpay dashboard (webhook)', async () => {
      const customer = await signUp('refund-dashboard');
      const { order, invitation } = await paidOrder(customer.id);
      const res = await webhook(
        refundEvent('refund.processed', order, PRICE),
      ).expect(200);
      expect(res.body.result).toBe('refunded');
      const stored = await t.prisma.order.findUniqueOrThrow({
        where: { id: order.id },
      });
      expect(stored.status).toBe('REFUNDED');
      expect(stored.refundedById).toBeNull();
      expect(
        await t.prisma.invitation.findUnique({ where: { id: invitation.id } }),
      ).toBeNull();

      // Redelivered or our own refund's webhook: nothing more happens.
      const again = await webhook(
        refundEvent('refund.created', order, PRICE),
      ).expect(200);
      expect(again.body.result).toBe('already-refunded');
    });

    it('keeps the invitation after a partial refund, and flags failed refunds', async () => {
      const customer = await signUp('refund-partial');
      const { order, invitation } = await paidOrder(customer.id);
      const partial = await webhook(
        refundEvent('refund.processed', order, 50000),
      ).expect(200);
      expect(partial.body.result).toBe('partial-refund');
      const failed = await webhook(
        refundEvent('refund.failed', order, 0),
      ).expect(200);
      expect(failed.body.result).toBe('refund-failed');

      const stored = await t.prisma.order.findUniqueOrThrow({
        where: { id: order.id },
      });
      expect(stored.status).toBe('PAID');
      expect(
        await t.prisma.invitation.findUnique({ where: { id: invitation.id } }),
      ).not.toBeNull();
    });

    it('shows refunded orders to the customer', async () => {
      const customer = await signUp('refund-visible');
      const { order } = await paidOrder(customer.id);
      await http()
        .post(`/v1/admin/orders/${order.id}/refund`)
        .set('Cookie', admin.cookies)
        .expect(200);
      const res = await http()
        .get('/v1/orders')
        .set('Cookie', customer.cookies)
        .expect(200);
      expect(res.body).toEqual([
        expect.objectContaining({ id: order.id, status: 'REFUNDED' }),
      ]);
    });
  });

  describe('orders and users', () => {
    it('lists and searches orders, paid and refunded by default', async () => {
      const customer = await signUp('orders-list');
      const { order } = await paidOrder(customer.id);
      const abandoned = await t.prisma.order.create({
        data: {
          userId: customer.id,
          templateId,
          amountInPaise: PRICE,
          razorpayOrderId: unique('order_adm'),
        },
      });

      const byEmail = await http()
        .get('/v1/admin/orders')
        .query({ q: customer.email })
        .set('Cookie', admin.cookies)
        .expect(200);
      expect(byEmail.body.items.map((o: { id: string }) => o.id)).toEqual([
        order.id,
      ]);
      expect(byEmail.body.items[0]).toMatchObject({
        user: { email: customer.email },
        template: { slug: TPL },
        invitation: { slug: expect.any(String) },
      });

      const unpaid = await http()
        .get('/v1/admin/orders')
        .query({ q: customer.email, status: 'abandoned' })
        .set('Cookie', admin.cookies)
        .expect(200);
      expect(unpaid.body.items.map((o: { id: string }) => o.id)).toEqual([
        abandoned.id,
      ]);

      const byPayment = await http()
        .get('/v1/admin/orders')
        .query({ q: order.razorpayPaymentId })
        .set('Cookie', admin.cookies)
        .expect(200);
      expect(byPayment.body.total).toBe(1);
    });

    it('shows a user with their orders and invitations', async () => {
      const customer = await signUp('user-detail');
      await paidOrder(customer.id);
      const list = await http()
        .get('/v1/admin/users')
        .query({ q: customer.email })
        .set('Cookie', admin.cookies)
        .expect(200);
      expect(list.body.items).toEqual([
        expect.objectContaining({
          id: customer.id,
          paidOrders: 1,
          invitations: 1,
          signInMethods: ['password'],
        }),
      ]);
      expect(list.body.items[0]).not.toHaveProperty('passwordHash');

      const detail = await http()
        .get(`/v1/admin/users/${customer.id}`)
        .set('Cookie', admin.cookies)
        .expect(200);
      expect(detail.body.orders).toHaveLength(1);
      expect(detail.body.invitationList).toHaveLength(1);
    });
  });

  describe('deleting an account', () => {
    it('removes personal data, keeps the orders, signs the user out and frees the email', async () => {
      const customer = await signUp('delete-me');
      const { order, file } = await paidOrder(customer.id);
      anonymisedIds.push(customer.id);

      await http()
        .delete(`/v1/admin/users/${customer.id}`)
        .set('Cookie', admin.cookies)
        .expect(204);

      const user = await t.prisma.user.findUniqueOrThrow({
        where: { id: customer.id },
      });
      expect(user).toMatchObject({
        name: 'Deleted user',
        email: `deleted-${customer.id}@deleted.invalid`,
        passwordHash: null,
        googleId: null,
        deletedAt: expect.any(Date),
      });
      expect(
        await t.prisma.invitation.count({ where: { userId: customer.id } }),
      ).toBe(0);
      expect(
        await t.prisma.session.count({ where: { userId: customer.id } }),
      ).toBe(0);
      expect(await exists(file)).toBe(false);
      const kept = await t.prisma.order.findUniqueOrThrow({
        where: { id: order.id },
      });
      expect(kept.status).toBe('PAID');

      // The old access token no longer counts as signed in.
      await http()
        .get('/v1/auth/me')
        .set('Cookie', customer.cookies)
        .expect(401);
      await http()
        .post('/v1/auth/login')
        .set('X-Forwarded-For', randomIp())
        .send({ email: customer.email, password: PASSWORD })
        .expect(401);
      // The address can be used for a new account.
      await http()
        .post('/v1/auth/register')
        .set('X-Forwarded-For', randomIp())
        .send({ name: 'Priya', email: customer.email, password: PASSWORD })
        .expect(201);
    });

    it('refuses to delete admins or yourself', async () => {
      const other = await signUpAdmin('other-admin');
      const res = await http()
        .delete(`/v1/admin/users/${other.id}`)
        .set('Cookie', admin.cookies)
        .expect(409);
      expect(res.body.error.code).toBe('CANNOT_DELETE_ADMIN');
      const self = await http()
        .delete(`/v1/admin/users/${admin.id}`)
        .set('Cookie', admin.cookies)
        .expect(400);
      expect(self.body.error.code).toBe('CANNOT_DELETE_SELF');
    });
  });

  describe('designs', () => {
    it('edits catalog fields; hidden designs leave the catalog and checkout', async () => {
      const list = await http()
        .get('/v1/admin/templates')
        .set('Cookie', admin.cookies)
        .expect(200);
      expect(list.body.categories).toContainEqual(
        expect.objectContaining({ slug: 'minimal' }),
      );
      expect(
        list.body.items.find((x: { id: string }) => x.id === templateId),
      ).toMatchObject({ slug: TPL, priceInPaise: PRICE, isActive: true });

      await http()
        .patch(`/v1/admin/templates/${templateId}`)
        .set('Cookie', admin.cookies)
        .send({
          name: 'Renamed Design',
          priceInPaise: 99900,
          tags: ['Gold', 'gold', 'floral'],
          seoTitle: null,
        })
        .expect(204);
      const updated = await t.prisma.template.findUniqueOrThrow({
        where: { id: templateId },
      });
      expect(updated).toMatchObject({
        name: 'Renamed Design',
        priceInPaise: 99900,
        tags: ['gold', 'floral'],
      });

      // New checkouts use the new price.
      const buyer = await signUp('new-price');
      const checkout = await http()
        .post('/v1/orders')
        .set('Cookie', buyer.cookies)
        .set('X-Forwarded-For', randomIp())
        .send({ templateSlug: TPL })
        .expect(201);
      expect(checkout.body.amountInPaise).toBe(99900);

      await http()
        .patch(`/v1/admin/templates/${templateId}`)
        .set('Cookie', admin.cookies)
        .send({ isActive: false })
        .expect(204);
      await http().get(`/v1/templates/${TPL}`).expect(404);
      await http()
        .post('/v1/orders')
        .set('Cookie', buyer.cookies)
        .set('X-Forwarded-For', randomIp())
        .send({ templateSlug: TPL })
        .expect(404);

      await http()
        .patch(`/v1/admin/templates/${templateId}`)
        .set('Cookie', admin.cookies)
        .send({ isActive: true, priceInPaise: PRICE })
        .expect(204);
    });

    it('rejects code-owned fields, unknown categories and bad prices', async () => {
      for (const body of [
        { schema: {} },
        { slug: 'new-slug' },
        { category: 'nope' },
        { priceInPaise: 99.5 },
        { priceInPaise: 0 },
        {},
      ]) {
        const res = await http()
          .patch(`/v1/admin/templates/${templateId}`)
          .set('Cookie', admin.cookies)
          .send(body)
          .expect(400);
        expect(res.body.error.code).toBe('VALIDATION_ERROR');
      }
    });

    describe('discounts', () => {
      const DAY = 24 * 60 * 60 * 1000;
      const inDays = (n: number) =>
        new Date(Date.now() + n * DAY).toISOString();
      const patch = (body: object) =>
        http()
          .patch(`/v1/admin/templates/${templateId}`)
          .set('Cookie', admin.cookies)
          .send(body);
      const publicPrice = async () =>
        (await http().get(`/v1/templates/${TPL}`).expect(200)).body.price;

      afterAll(async () => {
        await t.prisma.template.update({
          where: { id: templateId },
          data: {
            discountPercent: null,
            discountStartsAt: null,
            discountEndsAt: null,
          },
        });
      });

      it('shows a discount in the catalog and charges it at checkout', async () => {
        await patch({ discountPercent: 20 }).expect(204);
        // 20% off ₹1,499 = ₹1,199.20, to the paisa.
        expect(await publicPrice()).toEqual({
          amountInPaise: 119920,
          currency: 'INR',
          discount: { listPriceInPaise: PRICE, percent: 20, endsAt: null },
        });
        const listed = await http()
          .get('/v1/templates')
          .query({ sort: 'price-asc', pageSize: 48 })
          .expect(200);
        expect(
          listed.body.items.find((x: { slug: string }) => x.slug === TPL)?.price
            .amountInPaise,
        ).toBe(119920);

        const buyer = await signUp('discount');
        const checkout = await http()
          .post('/v1/orders')
          .set('Cookie', buyer.cookies)
          .set('X-Forwarded-For', randomIp())
          .send({ templateSlug: TPL, amountInPaise: 100 })
          .expect(201);
        expect(checkout.body.amountInPaise).toBe(119920);
        expect(t.gateway.created.at(-1)).toMatchObject({
          amountInPaise: 119920,
        });
        const order = await t.prisma.order.findUniqueOrThrow({
          where: { id: checkout.body.orderId },
        });
        expect(order).toMatchObject({
          amountInPaise: 119920,
          listPriceInPaise: PRICE,
          discountPercent: 20,
        });

        const detail = await http()
          .get(`/v1/admin/templates/${templateId}`)
          .set('Cookie', admin.cookies)
          .expect(200);
        expect(detail.body).toMatchObject({
          priceInPaise: PRICE,
          discountPercent: 20,
          discountState: 'active',
          currentPriceInPaise: 119920,
        });
        const [entry] = await t.prisma.adminAction.findMany({
          where: { targetId: templateId, action: 'template.update' },
          orderBy: { createdAt: 'desc' },
          take: 1,
        });
        expect(entry.details).toMatchObject({
          discount: { percent: 20, startsAt: null, endsAt: null },
        });
      });

      it('a scheduled discount only applies inside its window', async () => {
        const startsAt = inDays(1);
        const endsAt = inDays(2);
        await patch({
          discountPercent: 30,
          discountStartsAt: startsAt,
          discountEndsAt: endsAt,
        }).expect(204);
        expect(await publicPrice()).toEqual({
          amountInPaise: PRICE,
          currency: 'INR',
          discount: null,
        });
        const detail = await http()
          .get(`/v1/admin/templates/${templateId}`)
          .set('Cookie', admin.cookies)
          .expect(200);
        expect(detail.body).toMatchObject({
          discountState: 'scheduled',
          currentPriceInPaise: PRICE,
          discountStartsAt: startsAt,
          discountEndsAt: endsAt,
        });

        // Started an hour ago, ends tomorrow: on, and the end is public.
        await t.prisma.template.update({
          where: { id: templateId },
          data: { discountStartsAt: new Date(Date.now() - 60 * 60 * 1000) },
        });
        expect(await publicPrice()).toEqual({
          amountInPaise: 104930,
          currency: 'INR',
          discount: { listPriceInPaise: PRICE, percent: 30, endsAt },
        });

        // Switching it off clears the window too.
        await patch({ discountPercent: null }).expect(204);
        expect(
          await t.prisma.template.findUniqueOrThrow({
            where: { id: templateId },
            select: {
              discountPercent: true,
              discountStartsAt: true,
              discountEndsAt: true,
            },
          }),
        ).toEqual({
          discountPercent: null,
          discountStartsAt: null,
          discountEndsAt: null,
        });
        expect((await publicPrice()).discount).toBeNull();
      });

      it('rejects bad discounts, on the right field', async () => {
        for (const [body, path] of [
          [{ discountPercent: 0 }, 'discountPercent'],
          [{ discountPercent: 91 }, 'discountPercent'],
          [{ discountPercent: 12.5 }, 'discountPercent'],
          [{ discountPercent: '10' }, 'discountPercent'],
          [{ discountStartsAt: 'tomorrow' }, 'discountStartsAt'],
          [{ discountEndsAt: '2026-12-20T10:00:00' }, 'discountEndsAt'], // no zone
          [
            {
              discountPercent: 10,
              discountStartsAt: inDays(2),
              discountEndsAt: inDays(1),
            },
            'discountEndsAt',
          ],
          [
            { discountPercent: 10, discountEndsAt: inDays(-1) },
            'discountEndsAt',
          ],
          [{ discountEndsAt: inDays(1) }, 'discountPercent'], // no discount set
          [{ priceInPaise: 100, discountPercent: 50 }, 'discountPercent'], // < ₹1
        ] as const) {
          const res = await patch(body).expect(400);
          expect(res.body.error.code).toBe('VALIDATION_ERROR');
          expect(res.body.error.details).toContainEqual(
            expect.objectContaining({ path }),
          );
        }
        // Nothing was saved.
        expect(
          await t.prisma.template.findUniqueOrThrow({
            where: { id: templateId },
            select: { priceInPaise: true, discountPercent: true },
          }),
        ).toEqual({ priceInPaise: PRICE, discountPercent: null });
      });

      it('the scheduler notices when a discount starts or ends', async () => {
        const maintenance = t.app.get(MaintenanceService);
        const endsAt = new Date(Date.now() + 60 * 1000);
        await t.prisma.template.update({
          where: { id: templateId },
          data: { discountPercent: 10, discountEndsAt: endsAt },
        });
        // Read-only, and the website call is off in tests.
        expect(
          await maintenance.refreshCatalogIfDiscountsChanged(
            new Date(endsAt.getTime() + 60 * 1000),
          ),
        ).toBeGreaterThanOrEqual(1);
        // Already handled: the next minute finds nothing new.
        expect(
          await maintenance.refreshCatalogIfDiscountsChanged(
            new Date(endsAt.getTime() + 120 * 1000),
          ),
        ).toBe(0);
      });
    });

    it("re-seeding keeps the admin's catalog edits, unless reset", async () => {
      await t.prisma.template.update({
        where: { id: templateId },
        data: { name: 'Admin Name', priceInPaise: 77700, isActive: false },
      });
      const manifest = {
        name: 'Manifest Name',
        description: 'Used by the admin e2e tests, from the manifest',
        category: 'minimal' as const,
        tags: [],
        priceInPaise: PRICE,
        schema: schema as never,
        defaultData: { brideName: 'Changed sample' },
      };
      const loaded = [
        {
          slug: TPL,
          dir: '',
          html: templateHtml(manifest),
          manifest,
          assets: [],
        },
      ];
      const store = { put: async () => {}, delete: async () => {} };

      await syncTemplates(t.prisma as never, loaded, store);
      let row = await t.prisma.template.findUniqueOrThrow({
        where: { id: templateId },
      });
      expect(row).toMatchObject({
        name: 'Admin Name',
        priceInPaise: 77700,
        isActive: false,
        defaultData: { brideName: 'Changed sample' },
      });
      expect(row.html).toContain('Changed sample');

      await syncTemplates(t.prisma as never, loaded, store, {
        resetCatalog: true,
      });
      row = await t.prisma.template.findUniqueOrThrow({
        where: { id: templateId },
      });
      // Visibility stays the admin's call even on a reset.
      expect(row).toMatchObject({
        name: 'Manifest Name',
        priceInPaise: PRICE,
        isActive: false,
      });
      await t.prisma.template.update({
        where: { id: templateId },
        data: { isActive: true },
      });
    });
  });

  describe('stats', () => {
    it('counts paid and refunded sales by day and by design', async () => {
      const before = (
        await http().get('/v1/admin/stats').set('Cookie', admin.cookies)
      ).body;
      const customer = await signUp('stats');
      await paidOrder(customer.id);
      const { order } = await paidOrder(customer.id);
      await http()
        .post(`/v1/admin/orders/${order.id}/refund`)
        .set('Cookie', admin.cookies)
        .expect(200);

      const after = (
        await http()
          .get('/v1/admin/stats')
          .set('Cookie', admin.cookies)
          .expect(200)
      ).body;
      expect(after.revenue.grossInPaise - before.revenue.grossInPaise).toBe(
        2 * PRICE,
      );
      expect(
        after.revenue.refundedInPaise - before.revenue.refundedInPaise,
      ).toBe(PRICE);
      expect(after.revenue.netInPaise - before.revenue.netInPaise).toBe(PRICE);
      expect(after.last30Days).toHaveLength(30);
      const today = after.last30Days.at(-1);
      const todayBefore = before.last30Days.at(-1);
      expect(today.orders - todayBefore.orders).toBe(2);
      expect(
        after.byTemplate.find(
          (x: { templateId: string }) => x.templateId === templateId,
        ),
      ).toBeDefined();
    });
  });
});

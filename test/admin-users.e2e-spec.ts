import request from 'supertest';
import {
  createTestApp,
  deleteTestUsers,
  parseSetCookies,
  testEmail,
  type TestApp,
} from './utils/test-app.js';
import { templateHtml } from './utils/test-template.js';

const PASSWORD = 'correct horse battery';
const TPL = 'e2e-tpl-audit';

let counter = 0;
const unique = (prefix: string) =>
  `${prefix}${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const randomIp = () =>
  `198.19.${counter++ % 250}.${Math.floor(Math.random() * 250) + 1}`;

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

interface Account {
  id: string;
  email: string;
  cookies: string;
}

describe('Admin: activity log and customer management (e2e)', () => {
  let t: TestApp;
  let admin: Account;
  let templateId: string;
  const http = () => request(t.app.getHttpServer());

  const cookiesFrom = (res: request.Response) =>
    Object.entries(parseSetCookies(res.headers['set-cookie']))
      .map(([k, { value }]) => `${k}=${encodeURIComponent(value)}`)
      .join('; ');

  async function signUp(label: string, name = 'Priya'): Promise<Account> {
    const email = testEmail(label);
    const res = await http()
      .post('/v1/auth/register')
      .set('X-Forwarded-For', randomIp())
      .send({ name, email, password: PASSWORD })
      .expect(201);
    return { id: res.body.user.id as string, email, cookies: cookiesFrom(res) };
  }

  function signIn(email: string, password = PASSWORD) {
    return http()
      .post('/v1/auth/login')
      .set('X-Forwarded-For', randomIp())
      .send({ email, password });
  }

  async function signUpAdmin(label: string): Promise<Account> {
    const user = await signUp(label);
    await t.prisma.user.update({
      where: { id: user.id },
      data: { role: 'ADMIN' },
    });
    // A fresh session, so nothing cached from before the promotion.
    const res = await signIn(user.email).expect(200);
    return { ...user, cookies: cookiesFrom(res) };
  }

  const asAdmin = (method: 'get' | 'post' | 'patch', path: string) =>
    http()[method](path).set('Cookie', admin.cookies);

  const actionsFor = (targetId: string, action?: string) =>
    t.prisma.adminAction.findMany({
      where: { targetId, ...(action && { action }) },
    });

  beforeAll(async () => {
    t = await createTestApp();
    await t.prisma.template.deleteMany({ where: { slug: TPL } });
    templateId = (
      await t.prisma.template.create({
        data: {
          slug: TPL,
          html: templateHtml({ schema, defaultData: { brideName: 'Sample' } }),
          name: 'E2E Audit Design',
          description: 'Used by the admin-users e2e tests',
          category: 'minimal',
          tags: [],
          priceInPaise: 99900,
          isActive: false,
          schema,
          defaultData: { brideName: 'Sample' },
        },
      })
    ).id;
    admin = await signUpAdmin('aud-admin');
  });

  afterAll(async () => {
    await deleteTestUsers(t.prisma);
    await t.prisma.adminAction.deleteMany({
      where: { targetType: 'TEMPLATE', targetId: templateId },
    });
    await t.prisma.template.deleteMany({ where: { slug: TPL } });
    await t.app.close();
  });

  describe('role gating', () => {
    it('refuses customers on every new admin route', async () => {
      const customer = await signUp('aud-gate');
      const target = await signUp('aud-gate-target');
      const calls = [
        http().get('/v1/admin/activity'),
        http().get('/v1/admin/users/export.csv'),
        http()
          .post(`/v1/admin/users/${target.id}/suspend`)
          .send({ reason: 'x x x' }),
        http().post(`/v1/admin/users/${target.id}/reactivate`),
        http().post(`/v1/admin/users/${target.id}/sign-out-everywhere`),
        http().post(`/v1/admin/users/${target.id}/password-reset`),
        http().post(`/v1/admin/users/${target.id}/resend-verification`),
        http()
          .patch(`/v1/admin/users/${target.id}/role`)
          .send({ role: 'ADMIN' }),
      ];
      for (const call of calls) {
        await call.set('Cookie', customer.cookies).expect(403);
      }
      expect(await actionsFor(target.id)).toHaveLength(0);
    });
  });

  describe('suspending and reactivating', () => {
    it('signs the customer out at once, blocks sign-in, and emails the reason', async () => {
      const customer = await signUp('aud-susp');
      await http()
        .get('/v1/auth/me')
        .set('Cookie', customer.cookies)
        .expect(200);

      await asAdmin('post', `/v1/admin/users/${customer.id}/suspend`)
        .send({ reason: 'Spam invitations reported by guests' })
        .expect(204);

      // The access token they already hold stops working straight away.
      const me = await http()
        .get('/v1/auth/me')
        .set('Cookie', customer.cookies)
        .expect(401);
      expect(me.body.error.code).toBe('UNAUTHENTICATED');
      // Their sessions are gone, so refreshing fails too.
      await http()
        .post('/v1/auth/refresh')
        .set('Cookie', customer.cookies)
        .expect(401);
      // The right password gets a clear answer…
      const blocked = await signIn(customer.email).expect(403);
      expect(blocked.body.error.code).toBe('ACCOUNT_SUSPENDED');
      // …a wrong one doesn't reveal the suspension.
      const wrong = await signIn(customer.email, 'wrong password!').expect(401);
      expect(wrong.body.error.code).toBe('INVALID_CREDENTIALS');
      // "Forgot password" sends nothing they could use.
      const before = t.mail.sent.length;
      await http()
        .post('/v1/auth/forgot-password')
        .set('X-Forwarded-For', randomIp())
        .send({ email: customer.email })
        .expect(204);
      expect(t.mail.sent.length).toBe(before);

      const mail = t.mail.sent.filter((m) => m.to === customer.email).at(-1);
      expect(mail?.subject).toMatch(/suspended/);
      expect(mail?.text).toContain('Spam invitations reported by guests');

      const detail = await asAdmin(
        'get',
        `/v1/admin/users/${customer.id}`,
      ).expect(200);
      expect(detail.body).toMatchObject({
        status: 'suspended',
        suspension: {
          reason: 'Spam invitations reported by guests',
          by: { id: admin.id },
        },
        devices: [],
      });
      expect(detail.body.activity[0]).toMatchObject({
        action: 'user.suspend',
        admin: { id: admin.id },
        details: { reason: 'Spam invitations reported by guests' },
      });

      // Suspending again changes nothing and logs nothing.
      await asAdmin('post', `/v1/admin/users/${customer.id}/suspend`)
        .send({ reason: 'Again' })
        .expect(204);
      expect(await actionsFor(customer.id, 'user.suspend')).toHaveLength(1);

      await asAdmin('post', `/v1/admin/users/${customer.id}/reactivate`).expect(
        204,
      );
      await signIn(customer.email).expect(200);
      const back = t.mail.sent.filter((m) => m.to === customer.email).at(-1);
      expect(back?.subject).toMatch(/active again/);
      expect(await actionsFor(customer.id, 'user.reactivate')).toHaveLength(1);
      const after = await asAdmin(
        'get',
        `/v1/admin/users/${customer.id}`,
      ).expect(200);
      expect(after.body).toMatchObject({ status: 'active', suspension: null });
    });

    it('needs a reason', async () => {
      const customer = await signUp('aud-reason');
      const res = await asAdmin(
        'post',
        `/v1/admin/users/${customer.id}/suspend`,
      )
        .send({ reason: ' ' })
        .expect(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('refuses your own account and other admins', async () => {
      const self = await asAdmin('post', `/v1/admin/users/${admin.id}/suspend`)
        .send({ reason: 'testing' })
        .expect(400);
      expect(self.body.error.code).toBe('CANNOT_TARGET_SELF');

      const other = await signUpAdmin('aud-other-admin');
      const res = await asAdmin('post', `/v1/admin/users/${other.id}/suspend`)
        .send({ reason: 'testing' })
        .expect(409);
      expect(res.body.error.code).toBe('CANNOT_SUSPEND_ADMIN');
      expect(await actionsFor(other.id)).toHaveLength(0);
    });

    it('forgets the reason when the account is deleted, but keeps the entries', async () => {
      const customer = await signUp('aud-suspend-delete');
      await asAdmin('post', `/v1/admin/users/${customer.id}/suspend`)
        .send({ reason: 'Chargebacks from Priya’s card' })
        .expect(204);
      await http()
        .delete(`/v1/admin/users/${customer.id}`)
        .set('Cookie', admin.cookies)
        .expect(204);

      const entries = await t.prisma.adminAction.findMany({
        where: { targetId: customer.id },
        orderBy: { createdAt: 'asc' },
      });
      expect(entries.map((e) => [e.action, e.details])).toEqual([
        ['user.suspend', null],
        ['user.delete', null],
      ]);
      const row = await t.prisma.user.findUniqueOrThrow({
        where: { id: customer.id },
      });
      expect(row).toMatchObject({
        suspendedAt: null,
        suspendedReason: null,
        suspendedById: null,
      });
      // The anonymised row is not a test-domain address; remove it by id.
      await t.prisma.adminAction.deleteMany({
        where: { targetId: customer.id },
      });
      await t.prisma.user.delete({ where: { id: customer.id } });
    });
  });

  describe('roles', () => {
    it('applies at once, without signing in again', async () => {
      const customer = await signUp('aud-role');
      await http()
        .get('/v1/admin/stats')
        .set('Cookie', customer.cookies)
        .expect(403);

      await asAdmin('patch', `/v1/admin/users/${customer.id}/role`)
        .send({ role: 'ADMIN' })
        .expect(204);
      // Same token as before: the guard reads the role from the database.
      await http()
        .get('/v1/admin/stats')
        .set('Cookie', customer.cookies)
        .expect(200);

      await asAdmin('patch', `/v1/admin/users/${customer.id}/role`)
        .send({ role: 'USER' })
        .expect(204);
      await http()
        .get('/v1/admin/stats')
        .set('Cookie', customer.cookies)
        .expect(403);

      const log = await actionsFor(customer.id, 'user.role_change');
      expect(log.map((a) => a.details)).toEqual(
        expect.arrayContaining([
          { from: 'USER', to: 'ADMIN' },
          { from: 'ADMIN', to: 'USER' },
        ]),
      );
    });

    it('refuses to change your own role', async () => {
      const res = await asAdmin('patch', `/v1/admin/users/${admin.id}/role`)
        .send({ role: 'USER' })
        .expect(400);
      expect(res.body.error.code).toBe('CANNOT_CHANGE_OWN_ROLE');
    });
  });

  describe('sign-in help', () => {
    it('signs a customer out everywhere', async () => {
      const customer = await signUp('aud-signout');
      await signIn(customer.email).expect(200); // a second device
      const res = await asAdmin(
        'post',
        `/v1/admin/users/${customer.id}/sign-out-everywhere`,
      ).expect(200);
      expect(res.body).toEqual({ count: 2 });
      await http()
        .get('/v1/auth/me')
        .set('Cookie', customer.cookies)
        .expect(401);
      expect(
        await actionsFor(customer.id, 'user.sign_out_everywhere'),
      ).toHaveLength(1);
      // They can still sign in.
      await signIn(customer.email).expect(200);
    });

    it('emails a password-reset link the customer can use', async () => {
      const customer = await signUp('aud-reset');
      await asAdmin(
        'post',
        `/v1/admin/users/${customer.id}/password-reset`,
      ).expect(204);
      const token = t.mail.lastTokenFor(customer.email);
      expect(token).toBeTruthy();
      await http()
        .post('/v1/auth/reset-password')
        .set('X-Forwarded-For', randomIp())
        .send({ token, password: 'a brand new password' })
        .expect(204);
      await signIn(customer.email, 'a brand new password').expect(200);
      expect(
        await actionsFor(customer.id, 'user.password_reset_email'),
      ).toHaveLength(1);
    });

    it('resends the confirmation email, only while unconfirmed', async () => {
      const customer = await signUp('aud-verify');
      await asAdmin(
        'post',
        `/v1/admin/users/${customer.id}/resend-verification`,
      ).expect(204);
      const token = t.mail.lastTokenFor(customer.email);
      await http()
        .post('/v1/auth/verify-email')
        .set('X-Forwarded-For', randomIp())
        .send({ token })
        .expect(200);
      const again = await asAdmin(
        'post',
        `/v1/admin/users/${customer.id}/resend-verification`,
      ).expect(409);
      expect(again.body.error.code).toBe('ALREADY_VERIFIED');
      expect(
        await actionsFor(customer.id, 'user.verification_email'),
      ).toHaveLength(1);
    });
  });

  describe('customer list', () => {
    it('filters by status, counts each tab, and shows last seen and spending', async () => {
      const tag = unique('aud-list-');
      const buyer = await signUp(`${tag}-buyer`);
      const other = await signUp(`${tag}-other`);
      await t.prisma.order.create({
        data: {
          userId: buyer.id,
          templateId,
          amountInPaise: 99900,
          status: 'PAID',
          paidAt: new Date(),
          razorpayOrderId: unique('order_aud'),
          razorpayPaymentId: unique('pay_aud'),
        },
      });
      await asAdmin('post', `/v1/admin/users/${other.id}/suspend`)
        .send({ reason: 'testing filters' })
        .expect(204);

      const all = await asAdmin(
        'get',
        `/v1/admin/users?q=${tag}&sort=spent`,
      ).expect(200);
      expect(all.body.items.map((u: { id: string }) => u.id)).toEqual([
        buyer.id,
        other.id,
      ]);
      expect(all.body.items[0]).toMatchObject({
        status: 'active',
        spentInPaise: 99900,
        paidOrders: 1,
        liveInvitations: 0,
      });
      expect(all.body.items[0].lastSeenAt).not.toBeNull();
      expect(all.body.counts).toMatchObject({
        all: 2,
        active: 1,
        suspended: 1,
        unverified: 2,
        deleted: 0,
        admins: 0,
      });

      const suspended = await asAdmin(
        'get',
        `/v1/admin/users?q=${tag}&status=suspended`,
      ).expect(200);
      expect(suspended.body.items.map((u: { id: string }) => u.id)).toEqual([
        other.id,
      ]);
    });

    it('exports a CSV that only admins get, with formulas defused, and logs it', async () => {
      const tag = unique('aud-csv-');
      const customer = await signUp(`${tag}-x`, '=HYPERLINK("http://evil")');
      await http()
        .get(`/v1/admin/users/export.csv?q=${tag}`)
        .set('Cookie', customer.cookies)
        .expect(403);

      const res = await asAdmin('get', `/v1/admin/users/export.csv?q=${tag}`)
        .buffer(true)
        .parse((r, done) => {
          let body = '';
          r.setEncoding('utf8');
          r.on('data', (c: string) => (body += c));
          r.on('end', () => done(null, body));
        })
        .expect(200);
      expect(res.headers['content-type']).toMatch(/^text\/csv/);
      expect(res.headers['content-disposition']).toMatch(
        /attachment; filename="customers-/,
      );
      const text = res.body as string;
      expect(text.startsWith('﻿Email,Name,Phone,Status')).toBe(true);
      const lines = text.trim().split('\r\n');
      expect(lines).toHaveLength(2);
      expect(lines[1]).toContain(customer.email);
      expect(lines[1]).toContain(`"'=HYPERLINK(""http://evil"")"`);

      const log = await t.prisma.adminAction.findMany({
        where: { adminId: admin.id, action: 'user.export_csv' },
        orderBy: { createdAt: 'desc' },
        take: 1,
      });
      // Whether there was a search, never the search text.
      expect(log[0].details).toEqual({
        status: 'all',
        sort: 'joined',
        search: true,
      });
    });
  });

  describe('activity log', () => {
    it('records design edits and account deletions, newest first, with labels', async () => {
      await asAdmin('patch', `/v1/admin/templates/${templateId}`)
        .send({ sortOrder: 7 })
        .expect(204);
      const res = await asAdmin(
        'get',
        `/v1/admin/activity?targetType=TEMPLATE&targetId=${templateId}`,
      ).expect(200);
      expect(res.body.items[0]).toMatchObject({
        action: 'template.update',
        admin: { id: admin.id },
        target: { type: 'TEMPLATE', id: templateId, label: 'E2E Audit Design' },
        details: { slug: TPL, fields: ['sortOrder'] },
      });

      const customer = await signUp('aud-delete');
      await http()
        .delete(`/v1/admin/users/${customer.id}`)
        .set('Cookie', admin.cookies)
        .expect(204);
      const deleted = await asAdmin(
        'get',
        `/v1/admin/activity?targetId=${customer.id}`,
      ).expect(200);
      expect(deleted.body.items).toHaveLength(1);
      expect(deleted.body.items[0]).toMatchObject({
        action: 'user.delete',
        target: { type: 'USER', label: 'Deleted user' },
      });
      // Anonymised, so the @e2e.test cleanup won't find it.
      await t.prisma.adminAction.deleteMany({
        where: { targetId: customer.id },
      });
      await t.prisma.user.delete({ where: { id: customer.id } });
    });

    it('can filter by admin', async () => {
      const res = await asAdmin(
        'get',
        `/v1/admin/activity?admin=${admin.id}`,
      ).expect(200);
      expect(res.body.total).toBeGreaterThan(0);
      expect(
        res.body.items.every(
          (a: { admin: { id: string } }) => a.admin.id === admin.id,
        ),
      ).toBe(true);
    });
  });

  it('adds customer tiles to the overview', async () => {
    const res = await asAdmin('get', '/v1/admin/stats').expect(200);
    expect(res.body.customers).toEqual({
      total: expect.any(Number),
      newLast30Days: expect.any(Number),
      activeLast30Days: expect.any(Number),
      newThisMonth: expect.any(Number),
      suspended: expect.any(Number),
    });
  });
});

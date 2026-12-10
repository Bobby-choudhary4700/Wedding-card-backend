import request from 'supertest';
import {
  createTestApp,
  deleteTestUsers,
  parseSetCookies,
  testEmail,
  type TestApp,
} from './utils/test-app.js';

const PASSWORD = 'correct horse battery';

/** A different client IP per call, so the suite stays under the per-IP auth limits. */
const ip = () => `198.51.100.${Math.floor(Math.random() * 250) + 1}`;

function cookieHeader(setCookie: string | string[] | undefined): string {
  return Object.entries(parseSetCookies(setCookie))
    .map(([k, { value }]) => `${k}=${encodeURIComponent(value)}`)
    .join('; ');
}

describe('Account: /users/me (e2e)', () => {
  let t: TestApp;
  const http = () => request(t.app.getHttpServer());

  async function signUp(label: string) {
    const email = testEmail(label);
    const res = await http()
      .post('/v1/auth/register')
      .set('X-Forwarded-For', ip())
      .send({ name: 'Meera Iyer', email, password: PASSWORD })
      .expect(201);
    return { email, cookies: cookieHeader(res.headers['set-cookie']) };
  }

  /** A second signed-in device for the same account. */
  async function signIn(email: string, password = PASSWORD) {
    const res = await http()
      .post('/v1/auth/login')
      .set('X-Forwarded-For', ip())
      .set(
        'User-Agent',
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
      )
      .send({ email, password })
      .expect(200);
    return cookieHeader(res.headers['set-cookie']);
  }

  /** Whether a device's refresh cookie still works. */
  async function canRefresh(cookies: string): Promise<boolean> {
    const res = await http()
      .post('/v1/auth/refresh')
      .set('X-Forwarded-For', ip())
      .set('Cookie', cookies);
    return res.status === 200;
  }

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await deleteTestUsers(t.prisma);
    await t.app.close();
  });

  it('requires sign-in', async () => {
    await http().patch('/v1/users/me').send({ name: 'X' }).expect(401);
    await http().get('/v1/users/me/sessions').expect(401);
    await http().delete('/v1/users/me').send({}).expect(401);
  });

  describe('profile', () => {
    it('updates the name and a normalised phone number', async () => {
      const { cookies } = await signUp('profile');
      const res = await http()
        .patch('/v1/users/me')
        .set('Cookie', cookies)
        .send({ name: '  Meera R. Iyer ', phone: '+91 98765-43210' })
        .expect(200);
      expect(res.body.user).toMatchObject({
        name: 'Meera R. Iyer',
        phone: '9876543210',
      });
      const me = await http()
        .get('/v1/auth/me')
        .set('Cookie', cookies)
        .expect(200);
      expect(me.body.user.phone).toBe('9876543210');

      // An empty string removes it.
      const cleared = await http()
        .patch('/v1/users/me')
        .set('Cookie', cookies)
        .send({ phone: '' })
        .expect(200);
      expect(cleared.body.user.phone).toBeNull();
    });

    it('rejects invalid numbers, unknown fields and empty updates', async () => {
      const { cookies } = await signUp('profile-bad');
      for (const body of [
        { phone: '12345' },
        { phone: '5876543210' },
        { name: '' },
        { email: 'x@e2e.test' },
        { role: 'ADMIN' },
        {},
      ]) {
        const res = await http()
          .patch('/v1/users/me')
          .set('Cookie', cookies)
          .send(body)
          .expect(400);
        expect(res.body.error.code).toBe('VALIDATION_ERROR');
      }
    });
  });

  describe('changing the email address', () => {
    it('changes it only once the new address is confirmed', async () => {
      const { email, cookies } = await signUp('email-old');
      const newEmail = testEmail('email-new');

      await http()
        .post('/v1/users/me/email')
        .set('Cookie', cookies)
        .send({ newEmail, password: PASSWORD })
        .expect(204);
      const token = t.mail.lastTokenFor(newEmail);
      expect(token).toBeDefined();

      // Not changed yet.
      const before = await http()
        .get('/v1/auth/me')
        .set('Cookie', cookies)
        .expect(200);
      expect(before.body.user.email).toBe(email);

      // Works without being signed in (the link may be opened on a phone).
      const res = await http()
        .post('/v1/users/me/email/confirm')
        .send({ token })
        .expect(200);
      expect(res.body.user).toMatchObject({
        email: newEmail,
        emailVerified: true,
      });
      // The old address is told.
      expect(t.mail.sent.filter((m) => m.to === email).at(-1)?.text).toContain(
        newEmail,
      );

      // Single use.
      const reuse = await http()
        .post('/v1/users/me/email/confirm')
        .send({ token })
        .expect(400);
      expect(reuse.body.error.code).toBe('INVALID_TOKEN');

      // Sign in with the new address; the old one no longer works.
      await signIn(newEmail);
      await http()
        .post('/v1/auth/login')
        .set('X-Forwarded-For', ip())
        .send({ email, password: PASSWORD })
        .expect(401);
    });

    it('needs the current password, a different and unused address', async () => {
      const { email, cookies } = await signUp('email-checks');
      const other = await signUp('email-taken');

      const wrong = await http()
        .post('/v1/users/me/email')
        .set('Cookie', cookies)
        .send({ newEmail: testEmail('x'), password: 'not my password' })
        .expect(400);
      expect(wrong.body.error.code).toBe('WRONG_PASSWORD');

      const missing = await http()
        .post('/v1/users/me/email')
        .set('Cookie', cookies)
        .send({ newEmail: testEmail('x') })
        .expect(400);
      expect(missing.body.error.code).toBe('WRONG_PASSWORD');

      const same = await http()
        .post('/v1/users/me/email')
        .set('Cookie', cookies)
        .send({ newEmail: email.toUpperCase(), password: PASSWORD })
        .expect(400);
      expect(same.body.error.code).toBe('SAME_EMAIL');

      const taken = await http()
        .post('/v1/users/me/email')
        .set('Cookie', cookies)
        .send({ newEmail: other.email, password: PASSWORD })
        .expect(409);
      expect(taken.body.error.code).toBe('EMAIL_TAKEN');
    });

    it('refuses the link if the address was taken in the meantime', async () => {
      const { cookies } = await signUp('email-race');
      const newEmail = testEmail('email-race-new');
      await http()
        .post('/v1/users/me/email')
        .set('Cookie', cookies)
        .send({ newEmail, password: PASSWORD })
        .expect(204);
      const token = t.mail.lastTokenFor(newEmail);
      // Someone signs up with that address before the link is opened.
      await http()
        .post('/v1/auth/register')
        .set('X-Forwarded-For', ip())
        .send({ name: 'Other', email: newEmail, password: PASSWORD })
        .expect(201);
      const res = await http()
        .post('/v1/users/me/email/confirm')
        .send({ token })
        .expect(409);
      expect(res.body.error.code).toBe('EMAIL_TAKEN');
    });
  });

  describe('changing the password', () => {
    it('keeps this device signed in, signs out the others and emails a notice', async () => {
      const { email, cookies } = await signUp('password');
      const phone = await signIn(email);

      const res = await http()
        .post('/v1/users/me/password')
        .set('Cookie', cookies)
        .send({ currentPassword: PASSWORD, newPassword: 'a brand new secret' })
        .expect(200);
      expect(res.body.user.hasPassword).toBe(true);

      await http().get('/v1/auth/me').set('Cookie', cookies).expect(200);
      expect(await canRefresh(cookies)).toBe(true);
      expect(await canRefresh(phone)).toBe(false);
      expect(t.mail.sent.filter((m) => m.to === email).at(-1)?.subject).toMatch(
        /password was changed/,
      );

      await signIn(email, 'a brand new secret');
    });

    it('needs the current password when the account has one', async () => {
      const { cookies } = await signUp('password-wrong');
      for (const currentPassword of ['nope nope nope', undefined]) {
        const res = await http()
          .post('/v1/users/me/password')
          .set('Cookie', cookies)
          .send({ currentPassword, newPassword: 'a brand new secret' })
          .expect(400);
        expect(res.body.error).toMatchObject({
          code: 'WRONG_PASSWORD',
          details: [{ path: 'currentPassword' }],
        });
      }
    });

    it('lets a Google-only account set its first password', async () => {
      const { email, cookies } = await signUp('password-google');
      await t.prisma.user.update({
        where: { email },
        data: { passwordHash: null },
      });
      const res = await http()
        .post('/v1/users/me/password')
        .set('Cookie', cookies)
        .send({ newPassword: 'my first password' })
        .expect(200);
      expect(res.body.user.hasPassword).toBe(true);
    });
  });

  describe('signed-in devices', () => {
    it('lists the devices, and signs out one or all the others', async () => {
      const { email, cookies } = await signUp('devices');
      const phone = await signIn(email);
      const tablet = await signIn(email);

      const list = await http()
        .get('/v1/users/me/sessions')
        .set('Cookie', cookies)
        .expect(200);
      const sessions = list.body.sessions as {
        id: string;
        device: string;
        ip: string | null;
        current: boolean;
      }[];
      expect(sessions).toHaveLength(3);
      expect(sessions.filter((s) => s.current)).toHaveLength(1);
      expect(sessions.map((s) => s.device)).toContain('Safari on iPhone');
      for (const s of sessions) {
        if (s.ip) expect(s.ip).toMatch(/•|…$/);
      }

      // This device can't be removed here (that's Sign out).
      const current = sessions.find((s) => s.current)!;
      const refused = await http()
        .delete(`/v1/users/me/sessions/${current.id}`)
        .set('Cookie', cookies)
        .expect(400);
      expect(refused.body.error.code).toBe('CURRENT_SESSION');

      // Sign out one other device.
      const phoneSession = await http()
        .get('/v1/users/me/sessions')
        .set('Cookie', phone)
        .expect(200);
      const phoneId = (
        phoneSession.body.sessions as { id: string; current: boolean }[]
      ).find((s) => s.current)!.id;
      await http()
        .delete(`/v1/users/me/sessions/${phoneId}`)
        .set('Cookie', cookies)
        .expect(204);
      expect(await canRefresh(phone)).toBe(false);
      expect(await canRefresh(tablet)).toBe(true);

      // Then all the others.
      const others = await http()
        .post('/v1/users/me/sessions/revoke-others')
        .set('Cookie', cookies)
        .expect(200);
      expect(others.body.count).toBe(1);
      expect(await canRefresh(cookies)).toBe(true);
    });

    it("can't sign out someone else's device", async () => {
      const a = await signUp('devices-a');
      const b = await signUp('devices-b');
      const bList = await http()
        .get('/v1/users/me/sessions')
        .set('Cookie', b.cookies)
        .expect(200);
      const bId = (bList.body.sessions as { id: string }[])[0].id;
      const res = await http()
        .delete(`/v1/users/me/sessions/${bId}`)
        .set('Cookie', a.cookies)
        .expect(404);
      expect(res.body.error.code).toBe('SESSION_NOT_FOUND');
      expect(await canRefresh(b.cookies)).toBe(true);
    });
  });

  describe('deleting your own account', () => {
    it('asks for the email and password, then deletes and signs out', async () => {
      const { email, cookies } = await signUp('delete-self');
      const phone = await signIn(email);
      const { id } = await t.prisma.user.findUniqueOrThrow({
        where: { email },
      });

      const mismatch = await http()
        .delete('/v1/users/me')
        .set('Cookie', cookies)
        .send({ confirmEmail: 'someone@e2e.test', password: PASSWORD })
        .expect(400);
      expect(mismatch.body.error.code).toBe('CONFIRMATION_MISMATCH');

      const wrong = await http()
        .delete('/v1/users/me')
        .set('Cookie', cookies)
        .send({ confirmEmail: email, password: 'not it at all' })
        .expect(400);
      expect(wrong.body.error.code).toBe('WRONG_PASSWORD');

      const res = await http()
        .delete('/v1/users/me')
        .set('Cookie', cookies)
        .send({ confirmEmail: ` ${email.toUpperCase()} `, password: PASSWORD })
        .expect(204);
      const cleared = parseSetCookies(res.headers['set-cookie']);
      expect(cleared.access_token?.value).toBe('');

      const row = await t.prisma.user.findUniqueOrThrow({ where: { id } });
      expect(row).toMatchObject({
        email: `deleted-${id}@deleted.invalid`,
        name: 'Deleted user',
        phone: null,
        passwordHash: null,
      });
      expect(row.deletedAt).not.toBeNull();
      expect(await canRefresh(phone)).toBe(false);
      await http().get('/v1/auth/me').set('Cookie', cookies).expect(401);

      // The address is free again.
      await http()
        .post('/v1/auth/register')
        .set('X-Forwarded-For', ip())
        .send({ name: 'Meera', email, password: PASSWORD })
        .expect(201);
      // The anonymised row is not a test-domain address; remove it by id.
      await t.prisma.user.delete({ where: { id } });
    });

    it('refuses for admins', async () => {
      const { email, cookies } = await signUp('delete-admin');
      await t.prisma.user.update({ where: { email }, data: { role: 'ADMIN' } });
      const res = await http()
        .delete('/v1/users/me')
        .set('Cookie', cookies)
        .send({ confirmEmail: email, password: PASSWORD })
        .expect(409);
      expect(res.body.error.code).toBe('CANNOT_DELETE_ADMIN');
    });
  });
});

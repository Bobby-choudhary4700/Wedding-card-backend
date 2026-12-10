import { Controller, Get } from '@nestjs/common';
import request from 'supertest';
import { Roles } from '../src/modules/auth/decorators/auth.decorators.js';
import {
  createTestApp,
  deleteTestUsers,
  parseSetCookies,
  testEmail,
  type TestApp,
} from './utils/test-app.js';

@Controller('__test/admin')
class AdminOnlyController {
  @Roles('ADMIN')
  @Get()
  ping() {
    return { ok: true };
  }
}

const PASSWORD = 'correct horse battery';

describe('Auth (e2e)', () => {
  let t: TestApp;
  const http = () => request(t.app.getHttpServer());

  /**
   * Registers a fresh user and returns its email + session cookies. Each call
   * comes from its own client IP (X-Forwarded-For, trusted from loopback), so
   * the suite doesn't trip the per-IP register limit.
   */
  async function signUp(label: string) {
    const email = testEmail(label);
    const res = await http()
      .post('/v1/auth/register')
      .set('X-Forwarded-For', randomIp())
      .send({ name: 'Priya', email, password: PASSWORD })
      .expect(201);
    return { email, cookies: cookieHeader(res.headers['set-cookie']) };
  }

  beforeAll(async () => {
    t = await createTestApp([AdminOnlyController]);
  });

  afterAll(async () => {
    await deleteTestUsers(t.prisma);
    await t.app.close();
  });

  describe('register', () => {
    it('creates the user, sets httpOnly session cookies and sends a verification email', async () => {
      const email = testEmail('reg');
      const res = await http()
        .post('/v1/auth/register')
        .set('X-Forwarded-For', randomIp())
        .send({
          name: '  Priya  ',
          email: `  ${email.toUpperCase()} `,
          password: PASSWORD,
        })
        .expect(201);

      expect(res.body.user).toEqual({
        id: expect.any(String),
        email, // normalised
        name: 'Priya', // trimmed
        phone: null,
        role: 'USER',
        emailVerified: false,
        hasPassword: true,
        createdAt: expect.any(String),
      });
      expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|\$argon2/);

      const cookies = parseSetCookies(res.headers['set-cookie']);
      for (const name of ['access_token', 'refresh_token']) {
        expect(cookies[name]?.value).toBeTruthy();
        expect(cookies[name]?.attributes).toMatch(/HttpOnly/i);
        expect(cookies[name]?.attributes).toMatch(/SameSite=Lax/i);
        expect(cookies[name]?.attributes).toMatch(/Path=\//);
      }
      expect(t.mail.lastTokenFor(email)).toBeTruthy();
    });

    it('rejects a duplicate email regardless of case', async () => {
      const { email } = await signUp('dup');
      const res = await http()
        .post('/v1/auth/register')
        .send({ name: 'X', email: email.toUpperCase(), password: PASSWORD })
        .expect(409);
      expect(res.body.error.code).toBe('EMAIL_TAKEN');
    });

    it('validates input', async () => {
      const res = await http()
        .post('/v1/auth/register')
        .send({ name: '', email: 'not-an-email', password: 'short' })
        .expect(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(
        res.body.error.details.map((d: { path: string }) => d.path).sort(),
      ).toEqual(['email', 'name', 'password']);
    });
  });

  describe('login, me and logout', () => {
    it('GET /auth/me needs a session', async () => {
      const res = await http().get('/v1/auth/me').expect(401);
      expect(res.body.error.code).toBe('UNAUTHENTICATED');
    });

    it('rejects a garbage access token', async () => {
      const res = await http()
        .get('/v1/auth/me')
        .set('Cookie', 'access_token=not.a.jwt')
        .expect(401);
      expect(res.body.error.code).toBe('UNAUTHENTICATED');
    });

    it('logs in with the right password and returns the same error for wrong password or unknown email', async () => {
      const { email } = await signUp('login');

      const wrong = await http()
        .post('/v1/auth/login')
        .send({ email, password: 'wrong password' })
        .expect(401);
      const unknown = await http()
        .post('/v1/auth/login')
        .send({ email: testEmail('nobody'), password: PASSWORD })
        .expect(401);
      expect(wrong.body).toEqual(unknown.body);
      expect(wrong.body.error.code).toBe('INVALID_CREDENTIALS');

      const ok = await http()
        .post('/v1/auth/login')
        .send({ email: email.toUpperCase(), password: PASSWORD })
        .expect(200);
      const cookies = cookieHeader(ok.headers['set-cookie']);

      const me = await http()
        .get('/v1/auth/me')
        .set('Cookie', cookies)
        .expect(200);
      expect(me.body.user.email).toBe(email);
    });

    it('accepts the access token as a Bearer header too', async () => {
      const { cookies } = await signUp('bearer');
      const access = cookies.match(/access_token=([^;]+)/)![1];
      await http()
        .get('/v1/auth/me')
        .set('Authorization', `Bearer ${access}`)
        .expect(200);
    });

    it('logout revokes the session and clears cookies', async () => {
      const { cookies } = await signUp('logout');
      const res = await http()
        .post('/v1/auth/logout')
        .set('Cookie', cookies)
        .expect(204);
      const cleared = parseSetCookies(res.headers['set-cookie']);
      expect(cleared.refresh_token?.attributes).toMatch(
        /Expires=Thu, 01 Jan 1970/,
      );

      await http().post('/v1/auth/refresh').set('Cookie', cookies).expect(401);
    });
  });

  describe('refresh rotation', () => {
    it('issues a new refresh token on every refresh', async () => {
      const { cookies } = await signUp('rotate');
      const res = await http()
        .post('/v1/auth/refresh')
        .set('Cookie', cookies)
        .expect(200);
      const next = parseSetCookies(res.headers['set-cookie']);
      expect(next.refresh_token.value).not.toBe(refreshOf(cookies));
      expect(next.access_token.value).toBeTruthy();
      expect(res.body.user.email).toMatch(/@e2e\.test$/);
    });

    it('accepts the previous token within the grace window without rotating again (parallel refreshes)', async () => {
      const { cookies } = await signUp('grace');
      const first = await http()
        .post('/v1/auth/refresh')
        .set('Cookie', cookies)
        .expect(200);
      const winner = cookieHeader(first.headers['set-cookie']);

      // A second request that still carried the old cookie gets a new access token only.
      const second = await http()
        .post('/v1/auth/refresh')
        .set('Cookie', cookies)
        .expect(200);
      const set = parseSetCookies(second.headers['set-cookie']);
      expect(set.access_token?.value).toBeTruthy();
      expect(set.refresh_token).toBeUndefined();

      // The winner's token stays valid.
      await http().post('/v1/auth/refresh').set('Cookie', winner).expect(200);
    });

    it('survives many simultaneous refreshes with the same cookie', async () => {
      const { cookies } = await signUp('burst');
      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          http().post('/v1/auth/refresh').set('Cookie', cookies),
        ),
      );
      expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
      const rotations = results.filter(
        (r) => parseSetCookies(r.headers['set-cookie']).refresh_token,
      );
      expect(rotations).toHaveLength(1);
      // The single rotated token is the live one.
      await http()
        .post('/v1/auth/refresh')
        .set('Cookie', cookieHeader(rotations[0].headers['set-cookie']))
        .expect(200);
    });

    it('treats reuse of an old token after the grace window as theft and revokes the session', async () => {
      const { cookies } = await signUp('reuse');
      const first = await http()
        .post('/v1/auth/refresh')
        .set('Cookie', cookies)
        .expect(200);
      const current = cookieHeader(first.headers['set-cookie']);

      // Pretend the rotation happened a minute ago.
      const sessionId = refreshOf(cookies).split('.')[0];
      await t.prisma.session.update({
        where: { id: sessionId },
        data: { rotatedAt: new Date(Date.now() - 60_000) },
      });

      const reused = await http()
        .post('/v1/auth/refresh')
        .set('Cookie', cookies)
        .expect(401);
      expect(reused.body.error.code).toBe('INVALID_REFRESH_TOKEN');
      // The legitimate holder is signed out too: the session is gone.
      await http().post('/v1/auth/refresh').set('Cookie', current).expect(401);
      expect(
        await t.prisma.session.findUnique({ where: { id: sessionId } }),
      ).toBeNull();
    });

    it('rejects a missing or malformed refresh cookie', async () => {
      await http().post('/v1/auth/refresh').expect(401);
      await http()
        .post('/v1/auth/refresh')
        .set('Cookie', 'refresh_token=garbage')
        .expect(401);
    });
  });

  describe('email verification', () => {
    it('verifies once with the emailed token', async () => {
      const { email, cookies } = await signUp('verify');
      const token = t.mail.lastTokenFor(email)!;

      const res = await http()
        .post('/v1/auth/verify-email')
        .send({ token })
        .expect(200);
      expect(res.body.user.emailVerified).toBe(true);

      const again = await http()
        .post('/v1/auth/verify-email')
        .send({ token })
        .expect(400);
      expect(again.body.error.code).toBe('INVALID_TOKEN');

      const me = await http()
        .get('/v1/auth/me')
        .set('Cookie', cookies)
        .expect(200);
      expect(me.body.user.emailVerified).toBe(true);
    });

    it('resend invalidates the previous link', async () => {
      const { email, cookies } = await signUp('resend');
      const oldToken = t.mail.lastTokenFor(email)!;
      await http()
        .post('/v1/auth/resend-verification')
        .set('Cookie', cookies)
        .expect(204);
      const newToken = t.mail.lastTokenFor(email)!;
      expect(newToken).not.toBe(oldToken);

      await http()
        .post('/v1/auth/verify-email')
        .send({ token: oldToken })
        .expect(400);
      await http()
        .post('/v1/auth/verify-email')
        .send({ token: newToken })
        .expect(200);
    });
  });

  describe('password reset', () => {
    it('does not reveal whether an email is registered', async () => {
      const before = t.mail.sent.length;
      await http()
        .post('/v1/auth/forgot-password')
        .send({ email: testEmail('ghost') })
        .expect(204);
      expect(t.mail.sent.length).toBe(before);
    });

    it('resets the password, signs out every device and the token is single-use', async () => {
      const { email, cookies } = await signUp('reset');
      await http().post('/v1/auth/forgot-password').send({ email }).expect(204);
      const token = t.mail.lastTokenFor(email)!;
      expect(t.mail.sent.at(-1)?.subject).toMatch(/reset/i);

      await http()
        .post('/v1/auth/reset-password')
        .send({ token, password: 'a brand new password' })
        .expect(204);

      await http().post('/v1/auth/refresh').set('Cookie', cookies).expect(401);
      await http()
        .post('/v1/auth/login')
        .send({ email, password: PASSWORD })
        .expect(401);
      await http()
        .post('/v1/auth/login')
        .send({ email, password: 'a brand new password' })
        .expect(200);

      const reuse = await http()
        .post('/v1/auth/reset-password')
        .send({ token, password: 'yet another password' })
        .expect(400);
      expect(reuse.body.error.code).toBe('INVALID_TOKEN');
    });
  });

  describe('roles', () => {
    it('blocks users from admin routes and lets admins in', async () => {
      const { email, cookies } = await signUp('role');
      const denied = await http()
        .get('/v1/__test/admin')
        .set('Cookie', cookies)
        .expect(403);
      expect(denied.body.error.code).toBe('FORBIDDEN');

      await t.prisma.user.update({ where: { email }, data: { role: 'ADMIN' } });
      // The role is inside the access token, so it applies from the next sign-in.
      const login = await http()
        .post('/v1/auth/login')
        .send({ email, password: PASSWORD })
        .expect(200);
      await http()
        .get('/v1/__test/admin')
        .set('Cookie', cookieHeader(login.headers['set-cookie']))
        .expect(200);
    });

    it('requires authentication before checking roles', () =>
      http().get('/v1/__test/admin').expect(401));
  });

  describe('Google sign-in', () => {
    it('redirects back to login when Google is not configured, keeping a safe next path', async () => {
      const res = await http()
        .get('/v1/auth/google?next=/dashboard/checkout/royal')
        .expect(302);
      expect(res.headers.location).toBe(
        'http://localhost:3000/login?error=google_unavailable&next=%2Fdashboard%2Fcheckout%2Froyal',
      );
    });

    it('never redirects off-site', async () => {
      const res = await http()
        .get('/v1/auth/google?next=//evil.example')
        .expect(302);
      expect(res.headers.location).toContain('next=%2Fdashboard');
      expect(res.headers.location).not.toContain('evil');
    });

    it('callback without a matching state fails safely', async () => {
      const res = await http()
        .get('/v1/auth/google/callback?code=x&state=y')
        .expect(302);
      expect(res.headers.location).toContain('/login?error=google_failed');
    });
  });

  describe('rate limiting', () => {
    it('limits forgot-password to 10 requests per minute per IP', async () => {
      // Earlier tests in this file already used some of the budget.
      let last = 0;
      for (let i = 0; i < 12; i++) {
        last = (
          await http()
            .post('/v1/auth/forgot-password')
            .send({ email: testEmail('rl') })
        ).status;
        if (last === 429) break;
      }
      expect(last).toBe(429);
      const res = await http()
        .post('/v1/auth/forgot-password')
        .send({ email: testEmail('rl') });
      expect(res.body.error.code).toBe('TOO_MANY_REQUESTS');
    });
  });
});

function randomIp(): string {
  const octet = () => Math.floor(Math.random() * 254) + 1;
  return `203.0.${octet()}.${octet()}`; // TEST-NET-3 range
}

/** Turns Set-Cookie headers into a Cookie request header. */
function cookieHeader(setCookie: string | string[] | undefined): string {
  return Object.entries(parseSetCookies(setCookie))
    .map(([name, { value }]) => `${name}=${encodeURIComponent(value)}`)
    .join('; ');
}

function refreshOf(cookies: string): string {
  return decodeURIComponent(cookies.match(/refresh_token=([^;]+)/)![1]);
}

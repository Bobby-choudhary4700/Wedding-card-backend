import { Body, Controller, Post } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { z } from 'zod';
import { currentRequestId } from '../src/common/request-context.js';
import type { Env } from '../src/config/env.schema.js';
import { Public } from '../src/modules/auth/decorators/auth.decorators.js';
import { MaintenanceService } from '../src/modules/maintenance/maintenance.service.js';
import { LOCAL_FILES_PATH } from '../src/modules/media/media.constants.js';
import { MediaService } from '../src/modules/media/media.service.js';
import {
  createTestApp,
  deleteTestUsers,
  testEmail,
  type TestApp,
} from './utils/test-app.js';
import { templateHtml } from './utils/test-template.js';

/** Reports the request id seen inside a handler, after the JSON body was parsed. */
@Public()
@Controller('__test')
class RequestIdProbeController {
  @Post('request-id')
  probe(@Body({ schema: z.object({ n: z.number() }) }) body: { n: number }) {
    return { n: body.n, requestId: currentRequestId() ?? null };
  }
}

const TPL = 'e2e-tpl-hardening';
const HOUR = 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('Hardening (e2e)', () => {
  let t: TestApp;
  const http = () => request(t.app.getHttpServer());
  const uploadsDir = path.resolve(
    process.env.LOCAL_UPLOADS_DIR ?? 'uploads-e2e',
  );

  beforeAll(async () => {
    t = await createTestApp([RequestIdProbeController]);
    await t.prisma.template.deleteMany({ where: { slug: TPL } });
    await t.prisma.template.create({
      data: {
        slug: TPL,
        html: templateHtml({
          schema: { version: 1, sections: [] },
          defaultData: {},
        }),
        name: 'E2E Hardening Design',
        description: 'Used by the hardening e2e tests',
        category: 'minimal',
        tags: [],
        priceInPaise: 99900,
        schema: { version: 1, sections: [] },
        defaultData: {},
      },
    });
  });

  afterAll(async () => {
    await deleteTestUsers(t.prisma);
    await t.prisma.template.deleteMany({ where: { slug: TPL } });
    await rm(uploadsDir, { recursive: true, force: true });
    await t.app.close();
  });

  describe('request ids', () => {
    it('gives every response an X-Request-Id', async () => {
      const res = await http().get('/v1/health').expect(200);
      expect(res.headers['x-request-id']).toMatch(UUID);
    });

    it('keeps a well-formed id from an upstream proxy', async () => {
      const res = await http()
        .get('/v1/health')
        .set('X-Request-Id', 'edge-1234abcd')
        .expect(200);
      expect(res.headers['x-request-id']).toBe('edge-1234abcd');
    });

    it('replaces a malformed id, so it cannot be injected into logs', async () => {
      const res = await http()
        .get('/v1/health')
        .set('X-Request-Id', 'bad id "with" spaces')
        .expect(200);
      expect(res.headers['x-request-id']).toMatch(UUID);
    });

    it('is still known inside handlers after the JSON body is parsed', async () => {
      const res = await http()
        .post('/v1/__test/request-id')
        .send({ n: 7 })
        .expect(201);
      expect(res.body).toEqual({
        n: 7,
        requestId: res.headers['x-request-id'],
      });
    });

    it('is on error responses too', async () => {
      const res = await http().get('/v1/nope').expect(404);
      expect(res.headers['x-request-id']).toMatch(UUID);
    });
  });

  describe('security headers', () => {
    it('sets Helmet headers and hides the framework', async () => {
      const res = await http().get('/v1/health').expect(200);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
      expect(res.headers['content-security-policy']).toContain(
        "default-src 'self'",
      );
      expect(res.headers['x-powered-by']).toBeUndefined();
    });

    it('allows CORS for the frontend origin only', async () => {
      const frontend = t.app
        .get<ConfigService<Env, true>>(ConfigService)
        .get('FRONTEND_URL', { infer: true });
      const allowed = await http().get('/v1/health').set('Origin', frontend);
      expect(allowed.headers['access-control-allow-origin']).toBe(frontend);
      expect(allowed.headers['access-control-allow-credentials']).toBe('true');
      // The allowed origin is fixed, so another site's origin is never echoed
      // back, and browsers refuse to hand that site the response.
      const other = await http()
        .get('/v1/health')
        .set('Origin', 'https://evil.example');
      expect(other.headers['access-control-allow-origin']).not.toBe(
        'https://evil.example',
      );
    });
  });

  describe('photo cleanup', () => {
    /** A user with one invitation, created directly in the DB. */
    async function userWithInvitation() {
      const user = await t.prisma.user.create({
        data: { email: testEmail('cleanup'), name: 'Priya' },
      });
      const template = await t.prisma.template.findUniqueOrThrow({
        where: { slug: TPL },
      });
      const order = await t.prisma.order.create({
        data: {
          userId: user.id,
          templateId: template.id,
          amountInPaise: template.priceInPaise,
          status: 'PAID',
          paidAt: new Date(),
          razorpayOrderId: `order_e2eclean${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
        },
      });
      const invitation = await t.prisma.invitation.create({
        data: {
          userId: user.id,
          templateId: template.id,
          orderId: order.id,
          slug: `${TPL}-${Math.random().toString(36).slice(2, 10)}`,
          title: 'Cleanup test',
          data: {},
        },
      });
      return { userId: user.id, invitationId: invitation.id };
    }

    async function photo(
      owner: { userId: string; invitationId: string },
      name: string,
      opts: { ageMs: number; confirmed: boolean },
    ) {
      const key = `users/${owner.userId}/invitations/${owner.invitationId}/${name}.webp`;
      const file = path.join(uploadsDir, key);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, 'x');
      const createdAt = new Date(Date.now() - opts.ageMs);
      await t.prisma.media.create({
        data: {
          userId: owner.userId,
          invitationId: owner.invitationId,
          key,
          mimeType: 'image/webp',
          sizeBytes: 1,
          createdAt,
          confirmedAt: opts.confirmed ? createdAt : null,
        },
      });
      return { key, file };
    }

    const exists = (file: string) =>
      stat(file).then(
        () => true,
        () => false,
      );

    it('removes abandoned uploads and unused old photos, and keeps everything else', async () => {
      const owner = await userWithInvitation();
      const abandoned = await photo(owner, 'abandoned', {
        ageMs: 2 * HOUR,
        confirmed: false,
      });
      const uploading = await photo(owner, 'uploading', {
        ageMs: 0,
        confirmed: false,
      });
      const used = await photo(owner, 'used', {
        ageMs: 48 * HOUR,
        confirmed: true,
      });
      const usedOldDomain = await photo(owner, 'old-domain', {
        ageMs: 48 * HOUR,
        confirmed: true,
      });
      const removed = await photo(owner, 'removed', {
        ageMs: 48 * HOUR,
        confirmed: true,
      });
      const justReplaced = await photo(owner, 'just-replaced', {
        ageMs: HOUR,
        confirmed: true,
      });

      // Referenced from nested data, once by the current URL and once by a
      // URL on a domain the site no longer uses.
      await t.prisma.invitation.update({
        where: { id: owner.invitationId },
        data: {
          data: {
            cover: { url: `${LOCAL_FILES_PATH}${used.key}` },
            events: [
              {
                photo: {
                  url: `https://old-cdn.example.com/${usedOldDomain.key}`,
                },
              },
            ],
          },
        },
      });

      const result = await t.app
        .get(MediaService)
        .cleanUp({ userId: owner.userId });
      expect(result).toEqual({ unconfirmed: 1, unused: 1 });

      const keys = (
        await t.prisma.media.findMany({
          where: { userId: owner.userId },
          select: { key: true },
        })
      ).map((m) => m.key);
      expect(keys.sort()).toEqual(
        [uploading.key, used.key, usedOldDomain.key, justReplaced.key].sort(),
      );
      expect(await exists(abandoned.file)).toBe(false);
      expect(await exists(removed.file)).toBe(false);
      expect(await exists(used.file)).toBe(true);
      expect(await exists(uploading.file)).toBe(true);
    });

    it("keeps a photo that another of the owner's invitations uses", async () => {
      const first = await userWithInvitation();
      const shared = await photo(first, 'shared', {
        ageMs: 48 * HOUR,
        confirmed: true,
      });
      // A second invitation of the same user references the first one's photo.
      const template = await t.prisma.template.findUniqueOrThrow({
        where: { slug: TPL },
      });
      const order = await t.prisma.order.create({
        data: {
          userId: first.userId,
          templateId: template.id,
          amountInPaise: 99900,
          status: 'PAID',
          paidAt: new Date(),
          razorpayOrderId: `order_e2eclean2${Date.now().toString(36)}`,
        },
      });
      await t.prisma.invitation.create({
        data: {
          userId: first.userId,
          templateId: template.id,
          orderId: order.id,
          slug: `${TPL}-second-${Math.random().toString(36).slice(2, 8)}`,
          title: 'Second',
          data: { gallery: [{ url: `${LOCAL_FILES_PATH}${shared.key}` }] },
        },
      });

      const result = await t.app
        .get(MediaService)
        .cleanUp({ userId: first.userId });
      expect(result).toEqual({ unconfirmed: 0, unused: 0 });
      expect(await exists(shared.file)).toBe(true);
    });
  });

  describe('maintenance run', () => {
    it('deletes expired sessions and spent sign-in links', async () => {
      const user = await t.prisma.user.create({
        data: { email: testEmail('maint'), name: 'Arjun' },
      });
      const past = new Date(Date.now() - HOUR);
      const future = new Date(Date.now() + HOUR);
      const [expired, live] = await Promise.all([
        t.prisma.session.create({
          data: { userId: user.id, refreshTokenHash: 'x', expiresAt: past },
        }),
        t.prisma.session.create({
          data: { userId: user.id, refreshTokenHash: 'y', expiresAt: future },
        }),
      ]);
      const [used, stale, pending] = await Promise.all(
        [
          { usedAt: new Date(), expiresAt: future },
          { usedAt: null, expiresAt: past },
          { usedAt: null, expiresAt: future },
        ].map((v, i) =>
          t.prisma.verificationToken.create({
            data: {
              userId: user.id,
              type: 'EMAIL_VERIFY',
              tokenHash: `e2e-maint-${Date.now()}-${i}`,
              ...v,
            },
          }),
        ),
      );

      // The photo step is covered above, scoped to test users. Stub it here,
      // so this test never touches photos in a shared development database.
      const media = t.app.get(MediaService);
      const spy = vi
        .spyOn(media, 'cleanUp')
        .mockResolvedValue({ unconfirmed: 0, unused: 0 });
      try {
        const report = await t.app.get(MaintenanceService).run();
        expect(report.expiredSessions).toBeGreaterThanOrEqual(1);
        expect(report.spentTokens).toBeGreaterThanOrEqual(2);
      } finally {
        spy.mockRestore();
      }

      const sessions = await t.prisma.session.findMany({
        where: { userId: user.id },
        select: { id: true },
      });
      expect(sessions.map((s) => s.id)).toEqual([live.id]);
      expect(expired).toBeDefined();
      const tokens = await t.prisma.verificationToken.findMany({
        where: { userId: user.id },
        select: { id: true },
      });
      expect(tokens.map((tk) => tk.id)).toEqual([pending.id]);
      expect([used.id, stale.id]).not.toContain(pending.id);
    });
  });
});

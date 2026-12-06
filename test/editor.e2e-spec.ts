import { rm } from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import {
  createTestApp,
  deleteTestUsers,
  parseSetCookies,
  testEmail,
  type TestApp,
} from './utils/test-app.js';
import { templateHtml } from './utils/test-template.js';

const TPL = 'e2e-tpl-edit';
const schema = {
  version: 1,
  sections: [
    {
      id: 'couple',
      label: 'Couple',
      fields: [
        {
          key: 'brideName',
          type: 'text',
          label: 'Bride',
          required: true,
          maxLength: 20,
        },
        { key: 'cover', type: 'image', label: 'Cover' },
        { key: 'gallery', type: 'gallery', label: 'Gallery', maxItems: 3 },
        { key: 'mapUrl', type: 'url', label: 'Map' },
      ],
    },
  ],
};

// A real (tiny) WebP: 1×1 pixel.
const WEBP = Buffer.from(
  'UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=',
  'base64',
);

describe('Editor: invitation saves & photo uploads (e2e)', () => {
  let t: TestApp;
  const http = () => request(t.app.getHttpServer());

  /** A user with one paid invitation, created directly in the DB. */
  async function userWithInvitation(label: string) {
    const res = await http()
      .post('/v1/auth/register')
      .set('X-Forwarded-For', `192.0.2.${Math.floor(Math.random() * 250) + 1}`)
      .send({
        name: 'Priya',
        email: testEmail(label),
        password: 'correct horse battery',
      })
      .expect(201);
    const cookies = Object.entries(parseSetCookies(res.headers['set-cookie']))
      .map(([k, { value }]) => `${k}=${encodeURIComponent(value)}`)
      .join('; ');
    const userId: string = res.body.user.id;
    const template = await t.prisma.template.findUniqueOrThrow({
      where: { slug: TPL },
    });
    const order = await t.prisma.order.create({
      data: {
        userId,
        templateId: template.id,
        amountInPaise: template.priceInPaise,
        status: 'PAID',
        paidAt: new Date(),
        razorpayOrderId: `order_e2eedit${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      },
    });
    const invitation = await t.prisma.invitation.create({
      data: {
        userId,
        templateId: template.id,
        orderId: order.id,
        slug: `${TPL}-${Math.random().toString(36).slice(2, 10)}`,
        title: 'Test invitation',
        data: { brideName: 'Sample' },
      },
    });
    return { cookies, userId, invitationId: invitation.id };
  }

  async function upload(
    cookies: string,
    invitationId: string,
    body = WEBP,
    type = 'image/webp',
  ) {
    const ticket = await http()
      .post('/v1/media/uploads')
      .set('Cookie', cookies)
      .send({ invitationId, contentType: type, size: body.length })
      .expect(201);
    return ticket.body as { mediaId: string; uploadUrl: string };
  }

  /** The upload URL is /api/v1/... (through the site); the API itself serves /v1/... */
  const apiPath = (url: string) => url.replace(/^\/api/, '');

  beforeAll(async () => {
    t = await createTestApp();
    await t.prisma.template.deleteMany({ where: { slug: TPL } });
    await t.prisma.template.create({
      data: {
        slug: TPL,
        html: templateHtml({ schema, defaultData: { brideName: 'Sample' } }),
        name: 'E2E Editor Design',
        description: 'Used by the editor e2e tests',
        category: 'minimal',
        tags: [],
        priceInPaise: 99900,
        schema,
        defaultData: { brideName: 'Sample' },
      },
    });
  });

  afterAll(async () => {
    await t.prisma.media.deleteMany({
      where: { user: { email: { endsWith: '@e2e.test' } } },
    });
    await deleteTestUsers(t.prisma);
    await t.prisma.template.deleteMany({ where: { slug: TPL } });
    await rm(path.resolve(process.env.LOCAL_UPLOADS_DIR ?? 'uploads-e2e'), {
      recursive: true,
      force: true,
    });
    await t.app.close();
  });

  describe('saving content', () => {
    it('returns the design schema with the invitation, for the editor', async () => {
      const { cookies, invitationId } = await userWithInvitation('schema');
      const res = await http()
        .get(`/v1/invitations/${invitationId}`)
        .set('Cookie', cookies)
        .expect(200);
      expect(res.body.schema).toEqual(schema);
    });

    it('saves a draft (blank required fields are fine) and returns the new version', async () => {
      const { cookies, invitationId } = await userWithInvitation('save');
      const res = await http()
        .patch(`/v1/invitations/${invitationId}`)
        .set('Cookie', cookies)
        .send({
          title: 'Our wedding',
          data: { brideName: '', mapUrl: 'https://maps.google.com/?q=Goa' },
        })
        .expect(200);
      expect(res.body).toMatchObject({
        title: 'Our wedding',
        data: { brideName: '', mapUrl: 'https://maps.google.com/?q=Goa' },
      });
    });

    it('rejects malformed values with field paths', async () => {
      const { cookies, invitationId } = await userWithInvitation('invalid');
      const res = await http()
        .patch(`/v1/invitations/${invitationId}`)
        .set('Cookie', cookies)
        .send({
          data: { brideName: 'x'.repeat(21), mapUrl: 'javascript:alert(1)' },
        })
        .expect(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(
        res.body.error.details.map((d: { path: string }) => d.path).sort(),
      ).toEqual(['brideName', 'mapUrl']);
    });

    it('refuses photos that were not uploaded by this user', async () => {
      const { cookies, invitationId } = await userWithInvitation('foreign');
      const res = await http()
        .patch(`/v1/invitations/${invitationId}`)
        .set('Cookie', cookies)
        .send({
          data: {
            cover: { url: 'https://evil.example/tracker.png' },
            gallery: [{ url: '/api/v1/media/files/users/someone-else/x.webp' }],
          },
        })
        .expect(400);
      expect(
        res.body.error.details.map((d: { path: string }) => d.path),
      ).toEqual(['cover', 'gallery.0']);
    });

    it('refuses a save based on an outdated version (two tabs)', async () => {
      const { cookies, invitationId } = await userWithInvitation('stale');
      const first = await http()
        .get(`/v1/invitations/${invitationId}`)
        .set('Cookie', cookies)
        .expect(200);
      const base = first.body.updatedAt;
      await http()
        .patch(`/v1/invitations/${invitationId}`)
        .set('Cookie', cookies)
        .send({ data: { brideName: 'Tab one' }, baseUpdatedAt: base })
        .expect(200);
      const res = await http()
        .patch(`/v1/invitations/${invitationId}`)
        .set('Cookie', cookies)
        .send({ data: { brideName: 'Tab two' }, baseUpdatedAt: base })
        .expect(409);
      expect(res.body.error.code).toBe('STALE_INVITATION');
    });

    it("can't read or change someone else's invitation", async () => {
      const owner = await userWithInvitation('own');
      const other = await userWithInvitation('oth');
      await http()
        .get(`/v1/invitations/${owner.invitationId}`)
        .set('Cookie', other.cookies)
        .expect(404);
      await http()
        .patch(`/v1/invitations/${owner.invitationId}`)
        .set('Cookie', other.cookies)
        .send({ title: 'Hijacked' })
        .expect(404);
    });
  });

  describe('photo uploads (local storage in development)', () => {
    it('upload → confirm → served → usable in the invitation → deleted', async () => {
      const { cookies, invitationId, userId } =
        await userWithInvitation('photo');
      const { mediaId, uploadUrl } = await upload(cookies, invitationId);
      expect(uploadUrl).toMatch(
        new RegExp(`^/api/v1/media/local/${mediaId}\\?token=`),
      );

      // Before the file arrives, confirm refuses.
      const early = await http()
        .post(`/v1/media/${mediaId}/confirm`)
        .set('Cookie', cookies)
        .expect(400);
      expect(early.body.error.code).toBe('UPLOAD_MISSING');

      await http()
        .put(apiPath(uploadUrl))
        .set('content-type', 'image/webp')
        .send(WEBP)
        .expect(204);
      const confirmed = await http()
        .post(`/v1/media/${mediaId}/confirm`)
        .set('Cookie', cookies)
        .expect(200);
      expect(confirmed.body.url).toMatch(
        new RegExp(
          `^/api/v1/media/files/users/${userId}/invitations/${invitationId}/[\\w-]+\\.webp$`,
        ),
      );

      const served = await http().get(apiPath(confirmed.body.url)).expect(200);
      expect(served.headers['content-type']).toBe('image/webp');
      expect(served.headers['x-content-type-options']).toBe('nosniff');
      expect(Buffer.from(served.body).equals(WEBP)).toBe(true);

      await http()
        .patch(`/v1/invitations/${invitationId}`)
        .set('Cookie', cookies)
        .send({
          data: {
            brideName: 'Priya',
            cover: { url: confirmed.body.url, alt: 'Us' },
          },
        })
        .expect(200);

      await http()
        .delete(`/v1/media/${mediaId}`)
        .set('Cookie', cookies)
        .expect(204);
      await http().get(apiPath(confirmed.body.url)).expect(404);
    });

    it('rejects a bad token, a different content type and an oversized body', async () => {
      const { cookies, invitationId } = await userWithInvitation('reject');
      const { uploadUrl } = await upload(cookies, invitationId);
      const [base] = apiPath(uploadUrl).split('?');

      await http()
        .put(`${base}?token=1.forged`)
        .set('content-type', 'image/webp')
        .send(WEBP)
        .expect(403);
      await http()
        .put(apiPath(uploadUrl))
        .set('content-type', 'image/png')
        .send(WEBP)
        .expect(400);
      const big = Buffer.concat([WEBP, Buffer.alloc(100)]);
      await http()
        .put(apiPath(uploadUrl))
        .set('content-type', 'image/webp')
        .send(big)
        .expect(413);
    });

    it('validates upload requests and ownership', async () => {
      const owner = await userWithInvitation('upown');
      const other = await userWithInvitation('upoth');
      await http()
        .post('/v1/media/uploads')
        .set('Cookie', owner.cookies)
        .send({
          invitationId: owner.invitationId,
          contentType: 'image/gif',
          size: 10,
        })
        .expect(400);
      await http()
        .post('/v1/media/uploads')
        .set('Cookie', owner.cookies)
        .send({
          invitationId: owner.invitationId,
          contentType: 'image/webp',
          size: 6 * 1024 * 1024,
        })
        .expect(400);
      await http()
        .post('/v1/media/uploads')
        .set('Cookie', other.cookies)
        .send({
          invitationId: owner.invitationId,
          contentType: 'image/webp',
          size: 10,
        })
        .expect(404);
      const { mediaId } = await upload(owner.cookies, owner.invitationId);
      await http()
        .post(`/v1/media/${mediaId}/confirm`)
        .set('Cookie', other.cookies)
        .expect(404);
      await http()
        .delete(`/v1/media/${mediaId}`)
        .set('Cookie', other.cookies)
        .expect(404);
    });

    it('does not serve unconfirmed uploads or paths outside the uploads folder', async () => {
      const { cookies, invitationId } = await userWithInvitation('unconf');
      const { uploadUrl } = await upload(cookies, invitationId);
      await http()
        .put(apiPath(uploadUrl))
        .set('content-type', 'image/webp')
        .send(WEBP)
        .expect(204);
      const media = await t.prisma.media.findFirstOrThrow({
        where: { invitationId },
      });
      await http().get(`/v1/media/files/${media.key}`).expect(404); // not confirmed yet
      await http().get('/v1/media/files/..%2F..%2Fpackage.json').expect(404);
    });
  });
});

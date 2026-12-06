import request from 'supertest';
import {
  createTestApp,
  deleteTestUsers,
  parseSetCookies,
  testEmail,
  type TestApp,
} from './utils/test-app.js';
import { templateHtml } from './utils/test-template.js';

const TPL = 'e2e-tpl-pub';
const schema = {
  version: 1,
  sections: [
    {
      id: 'couple',
      label: 'Couple',
      fields: [
        { key: 'brideName', type: 'text', label: 'Bride', required: true },
        { key: 'groomName', type: 'text', label: 'Groom', required: true },
        { key: 'weddingDate', type: 'date', label: 'Date', required: true },
      ],
    },
  ],
};
const share = {
  title: '{brideName} & {groomName} are getting married',
  description: '{weddingDate}',
  slug: '{brideName}-weds-{groomName}',
};

describe('Publishing & public invitations (e2e)', () => {
  let t: TestApp;
  const http = () => request(t.app.getHttpServer());
  const unique = () => Math.random().toString(36).slice(2, 8);

  async function userWithInvitation(
    label: string,
    data: Record<string, string>,
  ) {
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
        razorpayOrderId: `order_e2epub${Date.now().toString(36)}${unique()}`,
      },
    });
    const invitation = await t.prisma.invitation.create({
      data: {
        userId,
        templateId: template.id,
        orderId: order.id,
        slug: `${TPL}-${unique()}${unique()}`,
        title: 'Test invitation',
        data,
      },
    });
    return { cookies, id: invitation.id, slug: invitation.slug };
  }

  const complete = {
    brideName: 'Priya',
    groomName: 'Arjun',
    weddingDate: '2027-02-14',
  };

  beforeAll(async () => {
    t = await createTestApp();
    await t.prisma.template.deleteMany({ where: { slug: TPL } });
    await t.prisma.template.create({
      data: {
        slug: TPL,
        html: templateHtml({ schema, defaultData: complete, share }),
        name: 'E2E Publish Design',
        description: 'Used by the publishing e2e tests',
        category: 'minimal',
        tags: [],
        priceInPaise: 99900,
        schema,
        defaultData: complete,
        share,
      },
    });
  });

  afterAll(async () => {
    await deleteTestUsers(t.prisma);
    await t.prisma.template.deleteMany({ where: { slug: TPL } });
    await t.app.close();
  });

  describe('choosing a link', () => {
    it('reports availability and format problems', async () => {
      const a = await userWithInvitation('slug-a', complete);
      const b = await userWithInvitation('slug-b', complete);
      const mine = await http()
        .get(`/v1/invitations/slug-available?slug=${a.slug}`)
        .set('Cookie', a.cookies)
        .expect(200);
      expect(mine.body.available).toBe(true); // its own link
      const theirs = await http()
        .get(`/v1/invitations/slug-available?slug=${a.slug}`)
        .set('Cookie', b.cookies)
        .expect(200);
      expect(theirs.body).toMatchObject({
        available: false,
        reason: 'This link is already taken',
      });
      for (const bad of [
        'ab',
        '-priya',
        'priya-',
        'priya--arjun',
        'Priya Arjun',
        'x'.repeat(61),
      ]) {
        const res = await http()
          .get(`/v1/invitations/slug-available?slug=${encodeURIComponent(bad)}`)
          .set('Cookie', a.cookies)
          .expect(200);
        expect(res.body.available, bad).toBe(false);
      }
    });

    it('changes the link, normalising case, and refuses one that is taken', async () => {
      const a = await userWithInvitation('set-a', complete);
      const b = await userWithInvitation('set-b', complete);
      const wanted = `priya-weds-arjun-${unique()}`;
      const res = await http()
        .patch(`/v1/invitations/${a.id}/slug`)
        .set('Cookie', a.cookies)
        .send({ slug: wanted.toUpperCase() })
        .expect(200);
      expect(res.body.slug).toBe(wanted);
      const clash = await http()
        .patch(`/v1/invitations/${b.id}/slug`)
        .set('Cookie', b.cookies)
        .send({ slug: wanted })
        .expect(409);
      expect(clash.body.error.code).toBe('SLUG_TAKEN');
      await http()
        .patch(`/v1/invitations/${b.id}/slug`)
        .set('Cookie', b.cookies)
        .send({ slug: 'no spaces allowed' })
        .expect(400);
    });
  });

  describe('publishing', () => {
    it('refuses to publish while required details are missing, naming each field', async () => {
      const { cookies, id } = await userWithInvitation('incomplete', {
        brideName: 'Priya',
      });
      const res = await http()
        .post(`/v1/invitations/${id}/publish`)
        .set('Cookie', cookies)
        .send({})
        .expect(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(
        res.body.error.details.map((d: { path: string }) => d.path).sort(),
      ).toEqual(['groomName', 'weddingDate']);
    });

    it('publishes: guests can read it (without any owner details), drafts stay private', async () => {
      const { cookies, id, slug } = await userWithInvitation('pub', complete);
      await http().get(`/v1/public/invitations/${slug}`).expect(404); // draft

      const res = await http()
        .post(`/v1/invitations/${id}/publish`)
        .set('Cookie', cookies)
        .send({ allowIndex: true })
        .expect(200);
      expect(res.body).toMatchObject({ status: 'PUBLISHED', allowIndex: true });
      expect(res.body.publishedAt).toBeTruthy();

      const guest = await http()
        .get(`/v1/public/invitations/${slug.toUpperCase()}`)
        .expect(200);
      expect(guest.body).toEqual({
        slug,
        data: complete,
        share,
        allowIndex: true,
        publishedAt: res.body.publishedAt,
        updatedAt: expect.any(String),
      });
      expect(JSON.stringify(guest.body)).not.toMatch(
        /userId|email|orderId|@e2e\.test/,
      );
      expect(guest.headers['cache-control']).toMatch(/max-age=0/);
    });

    it('keeps a live invitation complete: blanking a required field is refused', async () => {
      const { cookies, id } = await userWithInvitation('live', complete);
      await http()
        .post(`/v1/invitations/${id}/publish`)
        .set('Cookie', cookies)
        .send({})
        .expect(200);
      const res = await http()
        .patch(`/v1/invitations/${id}`)
        .set('Cookie', cookies)
        .send({ data: { ...complete, groomName: '' } })
        .expect(400);
      expect(res.body.error.details[0].path).toBe('groomName');
      await http()
        .patch(`/v1/invitations/${id}`)
        .set('Cookie', cookies)
        .send({ data: { ...complete, groomName: 'Arjun Kapoor' } })
        .expect(200);
    });

    it('unpublishing hides it again, and republishing keeps the first publish date', async () => {
      const { cookies, id, slug } = await userWithInvitation('unpub', complete);
      const first = await http()
        .post(`/v1/invitations/${id}/publish`)
        .set('Cookie', cookies)
        .send({})
        .expect(200);
      const un = await http()
        .post(`/v1/invitations/${id}/unpublish`)
        .set('Cookie', cookies)
        .expect(200);
      expect(un.body.status).toBe('DRAFT');
      await http().get(`/v1/public/invitations/${slug}`).expect(404);
      const again = await http()
        .post(`/v1/invitations/${id}/publish`)
        .set('Cookie', cookies)
        .send({})
        .expect(200);
      expect(again.body.publishedAt).toBe(first.body.publishedAt);
    });

    it("can't publish or rename someone else's invitation", async () => {
      const owner = await userWithInvitation('own', complete);
      const other = await userWithInvitation('oth', complete);
      await http()
        .post(`/v1/invitations/${owner.id}/publish`)
        .set('Cookie', other.cookies)
        .send({})
        .expect(404);
      await http()
        .post(`/v1/invitations/${owner.id}/unpublish`)
        .set('Cookie', other.cookies)
        .expect(404);
      await http()
        .patch(`/v1/invitations/${owner.id}/slug`)
        .set('Cookie', other.cookies)
        .send({ slug: `stolen-${unique()}` })
        .expect(404);
    });

    it('unknown links are 404 for guests', () =>
      http().get('/v1/public/invitations/no-such-invitation').expect(404));
  });
});

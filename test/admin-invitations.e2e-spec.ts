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
const TPL = 'e2e-tpl-links';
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
const complete = { brideName: 'Priya' };

let counter = 0;
const unique = () =>
  `${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const randomIp = () =>
  `198.18.${counter++ % 250}.${Math.floor(Math.random() * 250) + 1}`;

interface Account {
  id: string;
  email: string;
  cookies: string;
}

describe('Admin: invitation links (e2e)', () => {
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

  /** A paid order and its invitation, published unless `draft`. */
  async function invitationFor(
    owner: Account,
    options: { draft?: boolean; title?: string } = {},
  ) {
    const order = await t.prisma.order.create({
      data: {
        userId: owner.id,
        templateId,
        amountInPaise: 99900,
        status: 'PAID',
        paidAt: new Date(),
        razorpayOrderId: `order_e2elinks${unique()}`,
      },
    });
    return t.prisma.invitation.create({
      data: {
        userId: owner.id,
        templateId,
        orderId: order.id,
        slug: `e2e-links-${unique()}`,
        title: options.title ?? 'Our wedding',
        data: complete,
        ...(!options.draft && {
          status: 'PUBLISHED',
          publishedAt: new Date(),
        }),
      },
    });
  }

  const asAdmin = (method: 'get' | 'post', path: string) =>
    http()[method](path).set('Cookie', admin.cookies);
  const publicPage = (slug: string) =>
    http().get(`/v1/public/invitations/${slug}/page`);
  const actionsFor = (targetId: string) =>
    t.prisma.adminAction.findMany({
      where: { targetId },
      orderBy: { createdAt: 'asc' },
    });
  const lastMailTo = (email: string) =>
    t.mail.sent.filter((m) => m.to === email).at(-1);

  beforeAll(async () => {
    t = await createTestApp();
    await t.prisma.template.deleteMany({ where: { slug: TPL } });
    const template = await t.prisma.template.create({
      data: {
        slug: TPL,
        html: templateHtml({ schema, defaultData: complete }),
        name: 'E2E Links Design',
        description: 'Used by the invitation-link e2e tests',
        category: 'minimal',
        tags: [],
        priceInPaise: 99900,
        schema,
        defaultData: complete,
      },
    });
    templateId = template.id;
    const user = await signUp('links-admin', 'Link Admin');
    await t.prisma.user.update({
      where: { id: user.id },
      data: { role: 'ADMIN' },
    });
    const res = await http()
      .post('/v1/auth/login')
      .set('X-Forwarded-For', randomIp())
      .send({ email: user.email, password: PASSWORD })
      .expect(200);
    admin = { ...user, cookies: cookiesFrom(res) };
  });

  afterAll(async () => {
    await deleteTestUsers(t.prisma);
    await t.prisma.template.deleteMany({ where: { slug: TPL } });
    await t.app.close();
  });

  it('refuses customers on every route', async () => {
    const customer = await signUp('links-gate');
    const inv = await invitationFor(customer);
    for (const [method, path] of [
      ['get', '/v1/admin/invitations'],
      ['get', `/v1/admin/invitations/${inv.id}`],
      ['get', `/v1/admin/invitations/${inv.id}/preview`],
      ['post', `/v1/admin/invitations/${inv.id}/disable`],
      ['post', `/v1/admin/invitations/${inv.id}/enable`],
    ] as const) {
      await http()
        [method](path)
        .set('Cookie', customer.cookies)
        .send({ note: 'not allowed' })
        .expect(403);
    }
    expect(await actionsFor(inv.id)).toHaveLength(0);
  });

  describe('disabling and enabling a link', () => {
    it('takes the page offline (410), keeps editing open, and emails the owner', async () => {
      const owner = await signUp('links-owner');
      const inv = await invitationFor(owner, { title: 'Priya & Arjun' });
      await publicPage(inv.slug).expect(200);

      const note = 'The photos include someone who asked to be removed';
      await asAdmin('post', `/v1/admin/invitations/${inv.id}/disable`)
        .send({ note })
        .expect(204);

      const gone = await publicPage(inv.slug).expect(410);
      expect(gone.body.error.code).toBe('INVITATION_DISABLED');
      await http().get(`/v1/public/invitations/${inv.slug}`).expect(410);

      // The owner sees why, can still edit, but can't publish or rename.
      const own = await http()
        .get(`/v1/invitations/${inv.id}`)
        .set('Cookie', owner.cookies)
        .expect(200);
      expect(own.body.disabled).toMatchObject({ reason: 'ADMIN', note });
      await http()
        .patch(`/v1/invitations/${inv.id}`)
        .set('Cookie', owner.cookies)
        .send({ title: 'Priya & Arjun (edited)' })
        .expect(200);
      const publish = await http()
        .post(`/v1/invitations/${inv.id}/publish`)
        .set('Cookie', owner.cookies)
        .send({})
        .expect(409);
      expect(publish.body.error.code).toBe('INVITATION_DISABLED');
      const rename = await http()
        .patch(`/v1/invitations/${inv.id}/slug`)
        .set('Cookie', owner.cookies)
        .send({ slug: `e2e-links-renamed-${unique()}` })
        .expect(409);
      expect(rename.body.error.code).toBe('INVITATION_DISABLED');

      const mail = lastMailTo(owner.email);
      expect(mail?.subject).toContain('has been taken offline');
      expect(mail?.text).toContain(note);

      const again = await asAdmin(
        'post',
        `/v1/admin/invitations/${inv.id}/disable`,
      )
        .send({ note: 'twice' })
        .expect(409);
      expect(again.body.error.code).toBe('ALREADY_DISABLED');

      await asAdmin('post', `/v1/admin/invitations/${inv.id}/enable`).expect(
        204,
      );
      await publicPage(inv.slug).expect(200);
      expect(lastMailTo(owner.email)?.subject).toContain('is back online');
      // Enabling a link that's online changes nothing.
      await asAdmin('post', `/v1/admin/invitations/${inv.id}/enable`).expect(
        204,
      );

      const actions = await actionsFor(inv.id);
      expect(actions.map((a) => [a.action, a.adminId])).toEqual([
        ['invitation.disable', admin.id],
        ['invitation.enable', admin.id],
      ]);
      expect(actions[0].details).toEqual({ note, wasLive: true });
    });

    it('needs a note', async () => {
      const owner = await signUp('links-note');
      const inv = await invitationFor(owner);
      const res = await asAdmin(
        'post',
        `/v1/admin/invitations/${inv.id}/disable`,
      )
        .send({ note: '  ' })
        .expect(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      await publicPage(inv.slug).expect(200);
    });

    it('can disable a draft, which then can’t be published', async () => {
      const owner = await signUp('links-draft');
      const inv = await invitationFor(owner, { draft: true });
      await asAdmin('post', `/v1/admin/invitations/${inv.id}/disable`)
        .send({ note: 'Spam' })
        .expect(204);
      await http()
        .post(`/v1/invitations/${inv.id}/publish`)
        .set('Cookie', owner.cookies)
        .send({})
        .expect(409);
      // Drafts were never public: still a plain 404 for guests.
      await publicPage(inv.slug).expect(404);
      await asAdmin('post', `/v1/admin/invitations/${inv.id}/enable`).expect(
        204,
      );
      expect(lastMailTo(owner.email)?.text).toContain(
        'You can publish it again',
      );
    });
  });

  describe('with a suspension', () => {
    it('takes only live links offline, and reactivation restores only those', async () => {
      const owner = await signUp('links-susp');
      const live = await invitationFor(owner);
      const draft = await invitationFor(owner, { draft: true });
      const adminDisabled = await invitationFor(owner);
      const converted = await invitationFor(owner);
      await asAdmin('post', `/v1/admin/invitations/${adminDisabled.id}/disable`)
        .send({ note: 'Separate problem' })
        .expect(204);

      await asAdmin('post', `/v1/admin/users/${owner.id}/suspend`)
        .send({ reason: 'Chargebacks', takeLinksOffline: true })
        .expect(204);
      const rows = async () =>
        Object.fromEntries(
          (
            await t.prisma.invitation.findMany({
              where: { userId: owner.id },
              select: { id: true, disabledReason: true },
            })
          ).map((r) => [r.id, r.disabledReason]),
        );
      expect(await rows()).toEqual({
        [live.id]: 'ACCOUNT_SUSPENDED',
        [draft.id]: null,
        [adminDisabled.id]: 'ADMIN',
        [converted.id]: 'ACCOUNT_SUSPENDED',
      });
      await publicPage(live.slug).expect(410);
      expect(lastMailTo(owner.email)?.text).toContain(
        'your 2 published invitations offline',
      );
      const [suspendEntry] = await t.prisma.adminAction.findMany({
        where: { targetId: owner.id, action: 'user.suspend' },
      });
      expect(suspendEntry.details).toEqual({
        reason: 'Chargebacks',
        linksTakenOffline: 2,
      });

      // An admin decision on a suspended link outlives the reactivation.
      await asAdmin('post', `/v1/admin/invitations/${converted.id}/disable`)
        .send({ note: 'Also reported separately' })
        .expect(204);

      await asAdmin('post', `/v1/admin/users/${owner.id}/reactivate`).expect(
        204,
      );
      expect(await rows()).toEqual({
        [live.id]: null,
        [draft.id]: null,
        [adminDisabled.id]: 'ADMIN',
        [converted.id]: 'ADMIN',
      });
      await publicPage(live.slug).expect(200);
      expect(lastMailTo(owner.email)?.text).toContain(
        'Your invitation is back online',
      );
    });

    it('leaves links online by default', async () => {
      const owner = await signUp('links-susp-default');
      const live = await invitationFor(owner);
      await asAdmin('post', `/v1/admin/users/${owner.id}/suspend`)
        .send({ reason: 'Chargebacks' })
        .expect(204);
      await publicPage(live.slug).expect(200);
      const [entry] = await t.prisma.adminAction.findMany({
        where: { targetId: owner.id, action: 'user.suspend' },
      });
      expect(entry.details).toEqual({ reason: 'Chargebacks' });
    });
  });

  describe('list and detail', () => {
    it('filters by status, design and search (a pasted link works), with counts', async () => {
      const owner = await signUp('links-list', 'Kavya Listing');
      const live = await invitationFor(owner, { title: 'Kavya weds Rohan' });
      const draft = await invitationFor(owner, { draft: true });
      const off = await invitationFor(owner);
      await asAdmin('post', `/v1/admin/invitations/${off.id}/disable`)
        .send({ note: 'Spam' })
        .expect(204);

      const byOwner = await asAdmin(
        'get',
        `/v1/admin/invitations?q=${encodeURIComponent(owner.email)}`,
      ).expect(200);
      expect(byOwner.body.counts).toEqual({
        all: 3,
        live: 1,
        draft: 1,
        disabled: 1,
      });
      expect(
        byOwner.body.designs.map((d: { slug: string }) => d.slug),
      ).toContain(TPL);

      for (const [status, id] of [
        ['live', live.id],
        ['draft', draft.id],
        ['disabled', off.id],
      ]) {
        const res = await asAdmin(
          'get',
          `/v1/admin/invitations?status=${status}&q=${encodeURIComponent(owner.email)}`,
        ).expect(200);
        expect(res.body.items.map((i: { id: string }) => i.id)).toEqual([id]);
        expect(res.body.items[0].status).toBe(status);
      }

      const pasted = await asAdmin(
        'get',
        `/v1/admin/invitations?q=${encodeURIComponent(`https://${live.slug}.example.com/`)}`,
      ).expect(200);
      expect(pasted.body.items.map((i: { id: string }) => i.id)).toEqual([
        live.id,
      ]);
      const byTitle = await asAdmin(
        'get',
        `/v1/admin/invitations?q=kavya%20weds&template=${TPL}`,
      ).expect(200);
      expect(byTitle.body.items[0]).toMatchObject({
        id: live.id,
        title: 'Kavya weds Rohan',
        template: { slug: TPL },
        owner: { id: owner.id, name: 'Kavya Listing', status: 'active' },
      });
      expect(byTitle.body.items[0].url).toContain(live.slug);

      const detail = await asAdmin(
        'get',
        `/v1/admin/invitations/${off.id}`,
      ).expect(200);
      expect(detail.body).toMatchObject({
        status: 'disabled',
        published: true,
        disabled: { reason: 'ADMIN', note: 'Spam' },
        disabledBy: { id: admin.id, name: 'Link Admin' },
        order: { status: 'PAID', amountInPaise: 99900 },
      });
      expect(detail.body.activity[0]).toMatchObject({
        action: 'invitation.disable',
        target: { type: 'INVITATION', id: off.id, label: off.slug },
      });

      // The preview renders even though guests get a 410.
      const preview = await asAdmin(
        'get',
        `/v1/admin/invitations/${off.id}/preview`,
      ).expect(200);
      expect(preview.body.html).toContain('Priya');

      await asAdmin('get', '/v1/admin/invitations/doesnotexist0').expect(404);
    });

    it('counts links on the overview and customer pages', async () => {
      const owner = await signUp('links-stats');
      const live = await invitationFor(owner);
      const off = await invitationFor(owner);
      await asAdmin('post', `/v1/admin/invitations/${off.id}/disable`)
        .send({ note: 'Spam' })
        .expect(204);
      const stats = await asAdmin('get', '/v1/admin/stats').expect(200);
      expect(stats.body.invitations).toEqual({
        total: expect.any(Number),
        live: expect.any(Number),
        drafts: expect.any(Number),
        disabled: expect.any(Number),
      });
      expect(stats.body.invitations.disabled).toBeGreaterThanOrEqual(1);

      const user = await asAdmin('get', `/v1/admin/users/${owner.id}`).expect(
        200,
      );
      expect(user.body.liveInvitations).toBe(1);
      const list = Object.fromEntries(
        user.body.invitationList.map(
          (i: { id: string; disabledAt: string | null }) => [
            i.id,
            i.disabledAt !== null,
          ],
        ),
      );
      expect(list).toEqual({ [live.id]: false, [off.id]: true });
    });
  });

  it('forgets the notes about their links when the account is deleted', async () => {
    const owner = await signUp('links-delete');
    const inv = await invitationFor(owner);
    await asAdmin('post', `/v1/admin/invitations/${inv.id}/disable`)
      .send({ note: 'Photos of Priya’s cousin without consent' })
      .expect(204);
    await http()
      .delete(`/v1/admin/users/${owner.id}`)
      .set('Cookie', admin.cookies)
      .expect(204);

    const [entry] = await actionsFor(inv.id);
    expect(entry).toMatchObject({
      action: 'invitation.disable',
      details: null,
    });
    const listed = await asAdmin(
      'get',
      `/v1/admin/activity?targetType=INVITATION&targetId=${inv.id}`,
    ).expect(200);
    expect(listed.body.items[0].target.label).toBe('Deleted invitation');

    // The anonymised row is not a test-domain address; remove it by id.
    await t.prisma.adminAction.deleteMany({
      where: { targetId: { in: [owner.id, inv.id] } },
    });
    await t.prisma.order.deleteMany({ where: { userId: owner.id } });
    await t.prisma.user.delete({ where: { id: owner.id } });
  });
});

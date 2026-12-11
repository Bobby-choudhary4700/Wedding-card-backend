import { rm } from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import {
  createTestApp,
  deleteTestUsers,
  testEmail,
  type TestApp,
} from './utils/test-app.js';
import { templateHtml } from './utils/test-template.js';

/** Designs created here use this slug prefix, so cleanup can't touch real ones. */
const PREFIX = 'e2e-html-';
const PASSWORD = 'correct horse battery';
const FRONTEND = 'http://localhost:3000';

const schema = {
  version: 1,
  sections: [
    {
      id: 'couple',
      label: 'Couple',
      fields: [
        { key: 'brideName', type: 'text', label: 'Bride', required: true },
        { key: 'note', type: 'textarea', label: 'Note' },
      ],
    },
  ],
};
const manifest = {
  name: 'Manifest name (ignored on create)',
  schema,
  defaultData: { brideName: 'Sample Bride' },
  share: { title: '{brideName} is getting married' },
};
const body = `<main>
  <h1 class="bride">{{ brideName }}</h1>
  {% if note %}<p class="note">{{ note }}</p>{% endif %}
  <img src="{{ 'flower.png' | asset_url }}" alt="">
  <a href="{{ note | safe_url }}">link</a>
</main>
<script>document.body.dataset.ready = "1";</script>`;
const html = templateHtml(manifest, body);

/** A 1×1 transparent PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

const unique = () => Math.random().toString(36).slice(2, 10);
const randomIp = () =>
  `10.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}`;

describe('HTML templates (e2e)', () => {
  let t: TestApp;
  const http = () => request(t.app.getHttpServer());
  const uploadsDir = path.resolve(
    process.env.LOCAL_UPLOADS_DIR ?? 'uploads-e2e',
  );
  let admin: { id: string; cookies: string[] };
  let customer: { id: string; cookies: string[] };
  let templateId: string;
  const slug = `${PREFIX}${unique()}`;

  async function signUp(label: string) {
    const email = testEmail(`${label}-${unique()}`);
    const res = await http()
      .post('/v1/auth/register')
      .set('X-Forwarded-For', randomIp())
      .send({ email, password: PASSWORD, name: 'Priya' })
      .expect(201);
    return { id: res.body.user.id as string, email };
  }

  async function login(email: string) {
    const res = await http()
      .post('/v1/auth/login')
      .set('X-Forwarded-For', randomIp())
      .send({ email, password: PASSWORD })
      .expect(200);
    const raw = res.headers['set-cookie'] as unknown as string[];
    return raw.map((c) => c.split(';')[0]);
  }

  /** A paid order of the design, with an invitation holding `data`. */
  async function invitationOf(
    userId: string,
    data: Record<string, unknown>,
    status: 'DRAFT' | 'PUBLISHED' = 'DRAFT',
  ) {
    const order = await t.prisma.order.create({
      data: {
        userId,
        templateId,
        amountInPaise: 99900,
        status: 'PAID',
        paidAt: new Date(),
        razorpayOrderId: `order_e2ehtml${unique()}${unique()}`,
      },
    });
    return t.prisma.invitation.create({
      data: {
        userId,
        templateId,
        orderId: order.id,
        slug: `${PREFIX}inv-${unique()}`,
        title: 'Test invitation',
        data: data as never,
        status,
        publishedAt: status === 'PUBLISHED' ? new Date() : null,
      },
    });
  }

  beforeAll(async () => {
    t = await createTestApp();
    await t.prisma.template.deleteMany({
      where: { slug: { startsWith: PREFIX } },
    });
    const a = await signUp('html-admin');
    await t.prisma.user.update({
      where: { id: a.id },
      data: { role: 'ADMIN' },
    });
    admin = { id: a.id, cookies: await login(a.email) };
    const c = await signUp('html-customer');
    customer = { id: c.id, cookies: await login(c.email) };
  });

  afterAll(async () => {
    await deleteTestUsers(t.prisma);
    await t.prisma.template.deleteMany({
      where: { slug: { startsWith: PREFIX } },
    });
    await rm(uploadsDir, { recursive: true, force: true });
    await t.app.close();
  });

  describe('admin: checking and previewing a page', () => {
    it('is admin-only', async () => {
      await http().post('/v1/admin/templates/check').send({ html }).expect(401);
      await http()
        .post('/v1/admin/templates/check')
        .set('Cookie', customer.cookies)
        .send({ html })
        .expect(403);
    });

    it('lists every problem in a broken page', async () => {
      const broken = templateHtml(
        { schema, defaultData: {} },
        '<p>{{ groomName }}</p><script>var n = "{{ brideName }}";</script>' +
          '<button onclick="go(\'{{ brideName }}\')">x</button>',
      );
      const res = await http()
        .post('/v1/admin/templates/check')
        .set('Cookie', admin.cookies)
        .send({ html: broken })
        .expect(200);
      expect(res.body.ok).toBe(false);
      const text = res.body.problems.join('\n');
      expect(text).toMatch(/defaultData/); // brideName is required
      expect(text).toMatch(/inside <script>/);
      expect(text).toMatch(/onclick/);

      const unknown = await http()
        .post('/v1/admin/templates/check')
        .set('Cookie', admin.cookies)
        .send({ html: templateHtml(manifest, '<p>{{ groomName }}</p>') })
        .expect(200);
      expect(unknown.body.problems.join('\n')).toMatch(
        /\{\{ groomName \}\}.*isn't a field/,
      );

      const noManifest = await http()
        .post('/v1/admin/templates/check')
        .set('Cookie', admin.cookies)
        .send({ html: '<html><head></head><body>hi</body></html>' })
        .expect(200);
      expect(noManifest.body.problems[0]).toMatch(/Add the manifest/);
    });

    it('summarises a valid page and warns about assets not uploaded yet', async () => {
      const res = await http()
        .post('/v1/admin/templates/check')
        .set('Cookie', admin.cookies)
        .send({ html })
        .expect(200);
      expect(res.body).toMatchObject({
        ok: true,
        problems: [],
        assetNames: ['flower.png'],
        manifest: {
          name: 'Manifest name (ignored on create)',
          sections: [
            {
              label: 'Couple',
              fields: [
                { key: 'brideName', required: true, type: 'text' },
                { key: 'note', required: false, type: 'textarea' },
              ],
            },
          ],
        },
      });
      expect(res.body.warnings[0]).toMatch(/"flower\.png" isn't uploaded/);
    });

    it('previews with any content, escaping it', async () => {
      const res = await http()
        .post('/v1/admin/templates/preview')
        .set('Cookie', admin.cookies)
        .send({
          html,
          data: {
            brideName: '<img src=x onerror=alert(1)>',
            note: 'javascript:alert(1)',
          },
        })
        .expect(200);
      const page: string = res.body.html;
      expect(page).toContain('&lt;img src=x onerror=alert(1)&gt;');
      expect(page).not.toContain('<img src=x');
      expect(page).not.toMatch(/href="javascript:/i);
      expect(page).toMatch(
        /<meta http-equiv="Content-Security-Policy" content="[^"]*connect-src &#39;none&#39;/,
      );
      expect(page).toContain('id="wc-data"');
      expect(page).toContain('wc:ready'); // the preview script
      expect(page).not.toContain('wc-manifest');

      const bad = await http()
        .post('/v1/admin/templates/preview')
        .set('Cookie', admin.cookies)
        .send({ html: '<p>nope</p>' })
        .expect(400);
      expect(bad.body.error.code).toBe('TEMPLATE_INVALID');
    });
  });

  describe('admin: creating a design and its assets', () => {
    it('creates a hidden design and refuses a duplicate slug', async () => {
      const input = {
        html,
        slug,
        name: 'E2E HTML Design',
        description: 'Created by the HTML templates e2e tests',
        category: 'minimal',
        tags: ['e2e', 'e2e'],
        priceInPaise: 99900,
      };
      const res = await http()
        .post('/v1/admin/templates')
        .set('Cookie', admin.cookies)
        .send(input)
        .expect(201);
      expect(res.body.slug).toBe(slug);
      templateId = res.body.id;

      const row = await t.prisma.template.findUniqueOrThrow({
        where: { id: templateId },
      });
      expect(row).toMatchObject({
        name: 'E2E HTML Design', // the form wins over the manifest
        isActive: false,
        tags: ['e2e'],
        schema,
        defaultData: { brideName: 'Sample Bride' },
        share: { title: '{brideName} is getting married' },
      });
      await http().get(`/v1/templates/${slug}`).expect(404); // hidden

      const dup = await http()
        .post('/v1/admin/templates')
        .set('Cookie', admin.cookies)
        .send(input)
        .expect(409);
      expect(dup.body.error.code).toBe('TEMPLATE_SLUG_TAKEN');

      const invalid = await http()
        .post('/v1/admin/templates')
        .set('Cookie', admin.cookies)
        .send({ ...input, slug: `${PREFIX}bad`, html: '<p>x</p>' })
        .expect(400);
      expect(invalid.body.error.code).toBe('TEMPLATE_INVALID');

      const badSlug = await http()
        .post('/v1/admin/templates')
        .set('Cookie', admin.cookies)
        .send({ ...input, slug: 'Bad Slug' })
        .expect(400);
      expect(badSlug.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('shows the design with its source and missing assets', async () => {
      const res = await http()
        .get(`/v1/admin/templates/${templateId}`)
        .set('Cookie', admin.cookies)
        .expect(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body).toMatchObject({
        id: templateId,
        slug,
        html,
        assets: [],
        missingAssets: ['flower.png'],
        paidOrders: 0,
        invitations: 0,
        thumbnailUrl: null,
      });
    });

    it('uploads assets, serves them safely and uses thumbnail.* as the catalog picture', async () => {
      const res = await http()
        .put(`/v1/admin/templates/${templateId}/assets/flower.png`)
        .set('Cookie', admin.cookies)
        .set('Content-Type', 'application/octet-stream')
        .send(PNG)
        .expect(200);
      expect(res.body).toMatchObject({
        name: 'flower.png',
        mimeType: 'image/png',
        sizeBytes: PNG.length,
      });
      const url = new URL(res.body.url);
      expect(url.origin).toBe(FRONTEND);

      // Served through the API (the frontend proxies /api/*).
      const file = await http()
        .get(url.pathname.replace(/^\/api/, ''))
        .expect(200);
      expect(file.headers['content-type']).toBe('image/png');
      expect(file.headers['cross-origin-resource-policy']).toBe('cross-origin');
      expect(file.headers['content-security-policy']).toMatch(/sandbox/);

      await http()
        .put(`/v1/admin/templates/${templateId}/assets/thumbnail.png`)
        .set('Cookie', admin.cookies)
        .set('Content-Type', 'application/octet-stream')
        .send(PNG)
        .expect(200);

      const detail = await http()
        .get(`/v1/admin/templates/${templateId}`)
        .set('Cookie', admin.cookies)
        .expect(200);
      expect(detail.body.missingAssets).toEqual([]);
      expect(detail.body.thumbnailUrl).toMatch(/thumbnail\.png$/);
      expect(
        detail.body.assets.map((a: { name: string }) => a.name).sort(),
      ).toEqual(['flower.png', 'thumbnail.png']);

      // Deleting the thumbnail clears the catalog picture.
      await http()
        .delete(`/v1/admin/templates/${templateId}/assets/thumbnail.png`)
        .set('Cookie', admin.cookies)
        .expect(204);
      const row = await t.prisma.template.findUniqueOrThrow({
        where: { id: templateId },
      });
      expect(row.thumbnailKey).toBeNull();
    });

    it('refuses bad asset names, types and empty files', async () => {
      for (const name of ['run.exe', '..%2Fx.png', 'no-extension']) {
        const res = await http()
          .put(`/v1/admin/templates/${templateId}/assets/${name}`)
          .set('Cookie', admin.cookies)
          .set('Content-Type', 'application/octet-stream')
          .send(PNG);
        expect(res.status).toBe(400);
      }
      const empty = await http()
        .put(`/v1/admin/templates/${templateId}/assets/empty.png`)
        .set('Cookie', admin.cookies)
        .set('Content-Type', 'application/octet-stream')
        .send(Buffer.alloc(0))
        .expect(400);
      expect(empty.body.error.code).toBe('EMPTY_FILE');
      await http()
        .delete(`/v1/admin/templates/${templateId}/assets/missing.png`)
        .set('Cookie', admin.cookies)
        .expect(404);
    });
  });

  describe('pages', () => {
    it('serves the sample page of a visible design, sandboxed', async () => {
      await http().get(`/v1/templates/${slug}/page`).expect(404); // hidden
      await http()
        .patch(`/v1/admin/templates/${templateId}`)
        .set('Cookie', admin.cookies)
        .send({ isActive: true })
        .expect(204);

      const res = await http().get(`/v1/templates/${slug}/page`).expect(200);
      expect(res.headers['content-type']).toMatch(/^text\/html/);
      const csp = res.headers['content-security-policy'];
      expect(csp).toMatch(/sandbox allow-scripts/);
      expect(csp).not.toMatch(/allow-same-origin/);
      expect(csp).toMatch(new RegExp(`frame-ancestors ${FRONTEND}`));
      expect(res.headers['x-frame-options']).toBeUndefined();
      expect(res.text).toContain('<h1 class="bride">Sample Bride</h1>');
      expect(res.text).toMatch(/\/media\/files\/templates\/.+flower\.png/);
      expect(res.text).toContain('noindex');
    });

    it('serves a published invitation to guests with its share tags', async () => {
      const inv = await invitationOf(
        customer.id,
        { brideName: 'Priya </script><script>alert(1)</script>' },
        'PUBLISHED',
      );
      const res = await http()
        .get(`/v1/public/invitations/${inv.slug}/page`)
        .expect(200);
      expect(res.headers['cache-control']).toMatch(/max-age=0/);
      const csp = res.headers['content-security-policy'];
      expect(csp).toMatch(/sandbox allow-scripts/);
      expect(csp).toMatch(/frame-ancestors 'none'/);
      expect(csp).toMatch(/connect-src 'none'/);

      // Content is escaped in the page and can't close the #wc-data script.
      expect(res.text).not.toContain('<script>alert(1)</script>');
      expect(res.text.match(/<\/script>/g)?.length).toBe(
        res.text.match(/<script/g)?.length,
      );
      expect(res.text).toContain(
        '<meta property="og:title" content="Priya &lt;/script&gt;&lt;script&gt;alert(1)&lt;/script&gt; is getting married"',
      );
      expect(res.text).toContain(`${inv.slug}.`); // canonical subdomain URL
      expect(res.text).toMatch(/<meta name="robots" content="noindex/);
      expect(res.text).toContain('Make your own invitation');

      await t.prisma.invitation.update({
        where: { id: inv.id },
        data: { status: 'DRAFT' },
      });
      await http().get(`/v1/public/invitations/${inv.slug}/page`).expect(404);
    });

    it("previews the owner's unsaved content, and only the owner's", async () => {
      const inv = await invitationOf(customer.id, { brideName: 'Saved' });
      const res = await http()
        .post(`/v1/invitations/${inv.id}/preview`)
        .set('Cookie', customer.cookies)
        .send({ data: { brideName: 'Unsaved <b>' } })
        .expect(200);
      expect(res.body.html).toContain('Unsaved &lt;b&gt;');
      expect(res.body.html).toContain('wc:ready');

      const stranger = await signUp('html-stranger');
      const cookies = await login(stranger.email);
      const other = await http()
        .post(`/v1/invitations/${inv.id}/preview`)
        .set('Cookie', cookies)
        .send({ data: {} })
        .expect(404);
      expect(other.body.error.code).toBe('INVITATION_NOT_FOUND');
      await http()
        .post(`/v1/invitations/${inv.id}/preview`)
        .send({ data: {} })
        .expect(401);
    });
  });

  describe('admin: replacing and deleting', () => {
    it("refuses a version that would break customers' invitations", async () => {
      const live = await invitationOf(
        customer.id,
        { brideName: 'Priya' },
        'PUBLISHED',
      );
      const stricter = templateHtml({
        schema: {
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
                },
                {
                  key: 'note',
                  type: 'textarea',
                  label: 'Note',
                  required: true,
                },
              ],
            },
          ],
        },
        defaultData: { brideName: 'Sample', note: 'Hi' },
      });
      const res = await http()
        .put(`/v1/admin/templates/${templateId}/html`)
        .set('Cookie', admin.cookies)
        .send({ html: stricter })
        .expect(409);
      expect(res.body.error.code).toBe('TEMPLATE_INCOMPATIBLE');
      expect(res.body.error.details).toContainEqual(
        expect.objectContaining({ path: live.slug }),
      );

      // Adding an optional field is fine.
      const compatible = templateHtml(
        {
          schema: {
            version: 1,
            sections: [
              {
                ...schema.sections[0],
                fields: [
                  ...schema.sections[0].fields,
                  { key: 'city', type: 'text', label: 'City' },
                ],
              },
            ],
          },
          defaultData: { brideName: 'Sample' },
        },
        '<h1>{{ brideName }} in {{ city | default: "town" }}</h1>',
      );
      await http()
        .put(`/v1/admin/templates/${templateId}/html`)
        .set('Cookie', admin.cookies)
        .send({ html: compatible })
        .expect(204);
      const page = await http()
        .get(`/v1/public/invitations/${live.slug}/page`)
        .expect(200);
      expect(page.text).toContain('<h1>Priya in town</h1>');
    });

    it('only deletes designs nobody has ordered', async () => {
      const used = await http()
        .delete(`/v1/admin/templates/${templateId}`)
        .set('Cookie', admin.cookies)
        .expect(409);
      expect(used.body.error.code).toBe('TEMPLATE_HAS_ORDERS');

      const fresh = await http()
        .post('/v1/admin/templates')
        .set('Cookie', admin.cookies)
        .send({
          html: templateHtml({ schema, defaultData: { brideName: 'X' } }),
          slug: `${PREFIX}${unique()}`,
          name: 'Throwaway',
          description: 'Deleted right away',
          category: 'minimal',
          priceInPaise: 9900,
        })
        .expect(201);
      const asset = await http()
        .put(`/v1/admin/templates/${fresh.body.id}/assets/thumbnail.png`)
        .set('Cookie', admin.cookies)
        .set('Content-Type', 'application/octet-stream')
        .send(PNG)
        .expect(200);
      await http()
        .delete(`/v1/admin/templates/${fresh.body.id}`)
        .set('Cookie', admin.cookies)
        .expect(204);
      // Each change wrote one log entry; the deleted design keeps its slug there.
      const log = await t.prisma.adminAction.findMany({
        where: { targetType: 'TEMPLATE', targetId: fresh.body.id },
        orderBy: { createdAt: 'asc' },
      });
      expect(log.map((a) => a.action)).toEqual([
        'template.create',
        'template.asset_upload',
        'template.delete',
      ]);
      expect(log[2].details).toMatchObject({ slug: fresh.body.slug });
      expect(
        await t.prisma.templateAsset.count({
          where: { templateId: fresh.body.id },
        }),
      ).toBe(0);
      await http()
        .get(new URL(asset.body.url).pathname.replace(/^\/api/, ''))
        .expect(404);
    });
  });

  describe('invitation links', () => {
    it('reserves platform subdomains', async () => {
      const inv = await invitationOf(customer.id, { brideName: 'Priya' });
      const res = await http()
        .get('/v1/invitations/slug-available?slug=admin')
        .set('Cookie', customer.cookies)
        .expect(200);
      expect(res.body).toMatchObject({
        available: false,
        reason: 'This link is reserved',
      });
      const taken = await http()
        .patch(`/v1/invitations/${inv.id}/slug`)
        .set('Cookie', customer.cookies)
        .send({ slug: 'www' })
        .expect(409);
      expect(taken.body.error.code).toBe('SLUG_RESERVED');
    });

    it("returns each invitation's subdomain URL", async () => {
      const res = await http()
        .get('/v1/invitations')
        .set('Cookie', customer.cookies)
        .expect(200);
      expect(res.body[0].url).toMatch(
        new RegExp(`^http://${PREFIX}inv-[a-z0-9]+\\.localhost:3000/$`),
      );
    });
  });

  describe('cross-site writes', () => {
    it('refuses writes sent from another origin, including sandboxed pages', async () => {
      for (const origin of [
        'https://evil.example',
        'null',
        `http://x.localhost:3000`,
      ]) {
        const res = await http()
          .post('/v1/auth/logout')
          .set('Origin', origin)
          .set('Cookie', customer.cookies)
          .expect(403);
        expect(res.body.error.code).toBe('FORBIDDEN_ORIGIN');
      }
      // Reads are fine from anywhere; writes from the site itself pass.
      await http()
        .get('/v1/templates')
        .set('Origin', 'https://evil.example')
        .expect(200);
      const ok = await http()
        .post('/v1/invitations/x/preview')
        .set('Origin', FRONTEND)
        .send({ data: {} });
      expect(ok.status).not.toBe(403);
    });

    it("accepts writes from the admin app's origin (ADMIN_URL)", async () => {
      const res = await http()
        .post('/v1/invitations/x/preview')
        .set('Origin', 'http://localhost:5173')
        .set('Cookie', customer.cookies)
        .send({ data: {} });
      expect(res.status).not.toBe(403);
      // CORS allows it too (a fallback; the app normally goes through its proxy).
      const preflight = await http()
        .options('/v1/auth/logout')
        .set('Origin', 'http://localhost:5173')
        .set('Access-Control-Request-Method', 'POST');
      expect(preflight.headers['access-control-allow-origin']).toBe(
        'http://localhost:5173',
      );
    });
  });
});

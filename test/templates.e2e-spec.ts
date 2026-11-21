import request from 'supertest';
import { createTestApp, type TestApp } from './utils/test-app.js';

/** Test templates use this componentKey prefix, so cleanup can't touch real ones. */
const PREFIX = 'e2e-tpl-';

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

describe('Templates (e2e)', () => {
  let t: TestApp;
  const http = () => request(t.app.getHttpServer());

  beforeAll(async () => {
    t = await createTestApp();
    await t.prisma.template.deleteMany({
      where: { componentKey: { startsWith: PREFIX } },
    });
    const base = {
      schema,
      defaultData: { brideName: 'Priya' },
      tags: [] as string[],
    };
    await t.prisma.template.createMany({
      data: [
        {
          ...base,
          componentKey: `${PREFIX}marigold`,
          slug: `${PREFIX}marigold`,
          name: 'E2E Marigold Zxq',
          description: 'Festive e2e design',
          category: 'indian',
          tags: ['zxq-festive'],
          priceInPaise: 149900,
          sortOrder: -1000,
        },
        {
          ...base,
          componentKey: `${PREFIX}linen`,
          slug: `${PREFIX}linen`,
          name: 'E2E Linen Zxq',
          description: 'Calm e2e design',
          category: 'minimal',
          priceInPaise: 99900,
          sortOrder: -999,
        },
        {
          ...base,
          componentKey: `${PREFIX}hidden`,
          slug: `${PREFIX}hidden`,
          name: 'E2E Hidden Zxq',
          description: 'Inactive e2e design',
          category: 'indian',
          priceInPaise: 1,
          isActive: false,
        },
      ],
    });
  });

  afterAll(async () => {
    await t.prisma.template.deleteMany({
      where: { componentKey: { startsWith: PREFIX } },
    });
    await t.app.close();
  });

  it('lists active templates without schema or sample data, publicly and cacheably', async () => {
    const res = await http().get('/v1/templates?q=zxq').expect(200);
    expect(res.headers['cache-control']).toMatch(/public/);
    expect(res.body).toMatchObject({
      page: 1,
      pageSize: 24,
      total: 2,
      totalPages: 1,
    });
    expect(res.body.items.map((i: { slug: string }) => i.slug)).toEqual([
      `${PREFIX}marigold`, // sortOrder -1000 comes first
      `${PREFIX}linen`,
    ]);
    expect(res.body.items[0]).toEqual({
      slug: `${PREFIX}marigold`,
      componentKey: `${PREFIX}marigold`,
      name: 'E2E Marigold Zxq',
      description: 'Festive e2e design',
      category: 'indian',
      tags: ['zxq-festive'],
      price: { amountInPaise: 149900, currency: 'INR' },
      thumbnailUrl: null,
    });
  });

  it('filters by category, searches tags, sorts by price and paginates', async () => {
    const indian = await http()
      .get('/v1/templates?q=zxq&category=indian')
      .expect(200);
    expect(indian.body.items.map((i: { slug: string }) => i.slug)).toEqual([
      `${PREFIX}marigold`,
    ]);

    const byTag = await http().get('/v1/templates?q=ZXQ-FESTIVE').expect(200);
    expect(byTag.body.total).toBe(1);

    const cheapFirst = await http()
      .get('/v1/templates?q=zxq&sort=price-asc')
      .expect(200);
    expect(cheapFirst.body.items[0].slug).toBe(`${PREFIX}linen`);

    const page2 = await http()
      .get('/v1/templates?q=zxq&pageSize=1&page=2')
      .expect(200);
    expect(page2.body).toMatchObject({
      page: 2,
      pageSize: 1,
      total: 2,
      totalPages: 2,
    });
    expect(page2.body.items).toHaveLength(1);
  });

  it('validates query parameters', async () => {
    const res = await http()
      .get('/v1/templates?category=gothic&pageSize=500')
      .expect(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(
      res.body.error.details.map((d: { path: string }) => d.path).sort(),
    ).toEqual(['category', 'pageSize']);
  });

  it('returns every category with counts', async () => {
    const res = await http().get('/v1/templates/categories').expect(200);
    const slugs = res.body.map((c: { slug: string }) => c.slug);
    expect(slugs).toEqual(['indian', 'minimal', 'floral', 'save-the-date']);
    const indian = res.body.find((c: { slug: string }) => c.slug === 'indian');
    expect(indian.count).toBeGreaterThanOrEqual(1);
    expect(indian.label).toBeTruthy();
  });

  it('returns a template with its schema, sample data and SEO fallbacks', async () => {
    const res = await http().get(`/v1/templates/${PREFIX}marigold`).expect(200);
    expect(res.body.schema).toEqual(schema);
    expect(res.body.defaultData).toEqual({ brideName: 'Priya' });
    expect(res.body.seo).toEqual({
      title: 'E2E Marigold Zxq wedding invitation',
      description: 'Festive e2e design',
    });
  });

  it('hides inactive templates and 404s unknown slugs', async () => {
    const hidden = await http()
      .get(`/v1/templates/${PREFIX}hidden`)
      .expect(404);
    expect(hidden.body.error.code).toBe('TEMPLATE_NOT_FOUND');
    await http().get('/v1/templates/does-not-exist').expect(404);
    await http().get('/v1/templates/Bad_Slug!').expect(400);
  });
});

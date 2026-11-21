import {
  schemaToZod,
  templateSchemaSchema,
  type TemplateSchema,
} from './template-schema.js';

const schema: TemplateSchema = {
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
        { key: 'story', type: 'textarea', label: 'Story' },
        { key: 'coverPhoto', type: 'image', label: 'Cover' },
        { key: 'gallery', type: 'gallery', label: 'Gallery', maxItems: 2 },
      ],
    },
    {
      id: 'details',
      label: 'Details',
      fields: [
        { key: 'weddingDate', type: 'date', label: 'Date', required: true },
        { key: 'startTime', type: 'time', label: 'Time' },
        { key: 'mapUrl', type: 'url', label: 'Map' },
        { key: 'accent', type: 'color', label: 'Accent' },
        { key: 'showCountdown', type: 'toggle', label: 'Countdown' },
        {
          key: 'font',
          type: 'select',
          label: 'Font',
          options: [
            { value: 'serif', label: 'Serif' },
            { value: 'script', label: 'Script' },
          ],
        },
        {
          key: 'events',
          type: 'list',
          label: 'Events',
          itemLabel: 'Event',
          minItems: 1,
          maxItems: 3,
          itemFields: [
            { key: 'name', type: 'text', label: 'Name', required: true },
            { key: 'date', type: 'date', label: 'Date' },
          ],
        },
      ],
    },
  ],
};

const complete = {
  brideName: 'Priya',
  story: 'We met at college.',
  coverPhoto: { url: 'https://cdn.example.com/a.webp', alt: 'Us' },
  gallery: [{ url: '/images/one.webp' }],
  weddingDate: '2027-02-14',
  startTime: '18:30',
  mapUrl: 'https://maps.google.com/?q=Jaipur',
  accent: '#7A1F2B',
  showCountdown: true,
  font: 'serif',
  events: [{ name: 'Sangeet', date: '2027-02-13' }],
};

describe('templateSchemaSchema', () => {
  it('accepts a well-formed schema', () => {
    expect(templateSchemaSchema.safeParse(schema).success).toBe(true);
  });

  it('rejects duplicate keys across sections', () => {
    const dup = structuredClone(schema);
    dup.sections[1].fields.push({
      key: 'brideName',
      type: 'text',
      label: 'Again',
    });
    const result = templateSchemaSchema.safeParse(dup);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0].message).toMatch(
      /duplicate field key "brideName"/,
    );
  });

  it('rejects unknown field types, non-camelCase keys and nested lists', () => {
    const bad = (field: unknown) =>
      templateSchemaSchema.safeParse({
        version: 1,
        sections: [{ id: 's', label: 'S', fields: [field] }],
      }).success;
    expect(bad({ key: 'x', type: 'video', label: 'X' })).toBe(false);
    expect(bad({ key: 'Bride-Name', type: 'text', label: 'X' })).toBe(false);
    expect(
      bad({
        key: 'outer',
        type: 'list',
        label: 'Outer',
        itemLabel: 'Item',
        itemFields: [
          {
            key: 'inner',
            type: 'list',
            label: 'In',
            itemLabel: 'I',
            itemFields: [],
          },
        ],
      }),
    ).toBe(false);
  });
});

describe('schemaToZod', () => {
  const publish = schemaToZod(schema, 'publish');
  const draft = schemaToZod(schema, 'draft');

  it('accepts complete content in both modes', () => {
    expect(publish.safeParse(complete).success).toBe(true);
    expect(draft.safeParse(complete).success).toBe(true);
  });

  it('allows an empty draft but enforces required fields on publish', () => {
    expect(draft.safeParse({}).success).toBe(true);
    expect(draft.safeParse({ brideName: '', weddingDate: '' }).success).toBe(
      true,
    );

    const result = publish.safeParse({
      ...complete,
      brideName: '  ',
      events: [],
    });
    expect(result.success).toBe(false);
    const paths = result.error!.issues.map((i) => i.path.join('.'));
    expect(paths).toEqual(expect.arrayContaining(['brideName', 'events']));
  });

  it('rejects malformed values even in drafts', () => {
    const cases: Record<string, unknown> = {
      weddingDate: '14/02/2027',
      startTime: '6pm',
      accent: 'red',
      font: 'comic-sans',
      showCountdown: 'yes',
      brideName: 'x'.repeat(21),
      gallery: [{ url: '/a' }, { url: '/b' }, { url: '/c' }], // maxItems 2
      events: [{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }], // maxItems 3
    };
    for (const [key, value] of Object.entries(cases)) {
      expect(draft.safeParse({ [key]: value }).success, key).toBe(false);
    }
  });

  it.each([
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'ftp://example.com/file',
  ])('never accepts the dangerous link %s', (url) => {
    expect(draft.safeParse({ mapUrl: url }).success).toBe(false);
  });

  it.each([
    'javascript:alert(1)',
    '//evil.example/x.png',
    'http://insecure.example/a.png',
  ])('never accepts the image URL %s', (url) => {
    expect(draft.safeParse({ coverPhoto: { url } }).success).toBe(false);
  });

  it('explains problems in plain language (shown to customers)', () => {
    const result = draft.safeParse({
      mapUrl: 'not a link',
      weddingDate: '14/02/2027',
      startTime: '7pm',
      accent: 'red',
    });
    const messages = Object.fromEntries(
      result.error!.issues.map((i) => [i.path.join('.'), i.message]),
    );
    expect(messages).toEqual({
      mapUrl: 'Enter a full link, starting with https://',
      weddingDate: 'Pick a date',
      startTime: 'Pick a time',
      accent: 'Pick a colour',
    });
  });

  it('trims text and strips unknown keys', () => {
    const parsed = draft.parse({ brideName: '  Priya  ', unknownField: 'x' });
    expect(parsed).toEqual({ brideName: 'Priya' });
  });
});

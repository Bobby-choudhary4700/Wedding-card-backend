import { describe, expect, it } from 'vitest';
import {
  analyzeTemplate,
  buildCsp,
  fillPattern,
  renderPage,
  scriptJson,
  type CompiledTemplate,
} from './template-html.js';

const manifest = {
  schema: {
    version: 1,
    sections: [
      {
        id: 'couple',
        label: 'Couple',
        fields: [
          { key: 'brideName', type: 'text', label: 'Bride', required: true },
          { key: 'venue', type: 'text', label: 'Venue' },
          { key: 'phone', type: 'text', label: 'Phone' },
          { key: 'weddingDate', type: 'date', label: 'Date' },
          { key: 'cover', type: 'image', label: 'Cover' },
          { key: 'showCountdown', type: 'toggle', label: 'Countdown' },
          {
            key: 'events',
            type: 'list',
            label: 'Events',
            itemLabel: 'Event',
            itemFields: [
              { key: 'name', type: 'text', label: 'Name' },
              { key: 'mapUrl', type: 'url', label: 'Map' },
            ],
          },
        ],
      },
    ],
  },
  defaultData: {
    brideName: 'Aanya',
    venue: 'Lake Palace',
    weddingDate: '2027-02-14',
    events: [{ name: 'Haldi', mapUrl: 'https://maps.google.com/?q=x' }],
  },
  share: {
    title: '{brideName} is getting married',
    description: '{weddingDate} · {venue}',
  },
};

function page(body: string, head = ''): string {
  return `<!doctype html><html><head>${head}<script type="application/json" id="wc-manifest">${JSON.stringify(manifest)}</script></head><body>${body}</body></html>`;
}

async function compile(source: string): Promise<CompiledTemplate> {
  const result = await analyzeTemplate(source);
  if (!result.ok) throw new Error(result.problems.join('\n'));
  return result.compiled;
}

const options = {
  mode: 'sample' as const,
  assets: { 'flower.png': 'https://cdn.example/templates/t1/abc-flower.png' },
  cspMeta: "default-src 'none'",
};

describe('analyzeTemplate', () => {
  it('accepts a valid page and lists the assets it uses', async () => {
    const result = await analyzeTemplate(
      page(
        `<h1>{{ brideName }}</h1><img src="{{ 'flower.png' | asset_url }}">`,
      ),
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.compiled.assetNames).toEqual(['flower.png']);
      expect(result.warnings).toEqual([
        'Asset "flower.png" isn\'t uploaded yet. Upload it under Assets.',
      ]);
    }
    const known = await analyzeTemplate(
      page(`<img src="{{ 'flower.png' | asset_url }}">`),
      ['flower.png'],
    );
    expect(known.ok && known.warnings).toEqual([]);
  });

  it('requires the manifest, a head and a body', async () => {
    const result = await analyzeTemplate('<p>{{ x }}</p>');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems.join('\n')).toMatch(/Add the manifest/);
      expect(result.problems.join('\n')).toMatch(/<head> and a <body>/);
    }
  });

  it('reports invalid manifest JSON and schema problems', async () => {
    const broken = await analyzeTemplate(
      '<html><head><script type="application/json" id="wc-manifest">{nope</script></head><body></body></html>',
    );
    expect(!broken.ok && broken.problems[0]).toMatch(/isn't valid JSON/);

    const unpublishable = await analyzeTemplate(
      page('').replace('"brideName":"Aanya",', ''),
    );
    expect(!unpublishable.ok && unpublishable.problems.join('\n')).toMatch(
      /defaultData\.brideName/,
    );
  });

  it('rejects variables that are not fields', async () => {
    const result = await analyzeTemplate(page('<p>{{ groomName }}</p>'));
    expect(!result.ok && result.problems[0]).toMatch(
      /\{\{ groomName \}\} \(line 1\) isn't a field/,
    );
  });

  it('allows loop variables and wc', async () => {
    const result = await analyzeTemplate(
      page('{% for e in events %}{{ e.name }}{% endfor %}{{ wc.mode }}'),
    );
    expect(result.ok).toBe(true);
  });

  it('rejects placeholders inside scripts and event handlers', async () => {
    const inScript = await analyzeTemplate(
      page('<script>var n = "{{ brideName }}";</script>'),
    );
    expect(!inScript.ok && inScript.problems[0]).toMatch(
      /aren't allowed inside <script>/,
    );
    const inHandler = await analyzeTemplate(
      page(`<button onclick="go('{{ venue }}')">x</button>`),
    );
    expect(!inHandler.ok && inHandler.problems[0]).toMatch(/onclick/);
  });

  it('rejects tags that read other files', async () => {
    for (const tag of ['include', 'render', 'layout']) {
      const result = await analyzeTemplate(page(`{% ${tag} 'x' %}`));
      expect(!result.ok && result.problems[0]).toMatch(/isn't supported/);
    }
  });

  it('rejects syntax errors and unknown filters', async () => {
    const syntax = await analyzeTemplate(page('{% if brideName %}open'));
    expect(syntax.ok).toBe(false);
    const filter = await analyzeTemplate(page('{{ brideName | nope }}'));
    expect(!filter.ok && filter.problems[0]).toMatch(/nope/);
  });

  it('rejects pages that are too large', async () => {
    const result = await analyzeTemplate(page('x'.repeat(700_000)));
    expect(!result.ok && result.problems[0]).toMatch(/larger than/);
  });
});

describe('renderPage', () => {
  it('escapes customer content everywhere, even through raw', async () => {
    const compiled = await compile(
      page(
        '<h1 title="{{ venue }}">{{ brideName }}</h1><p>{{ venue | raw }}</p>',
      ),
    );
    const html = await renderPage(
      compiled,
      { brideName: '<script>alert(1)</script>', venue: '" onmouseover="x' },
      options,
    );
    expect(html).not.toContain('<script>alert(1)');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('title="&#34; onmouseover=&#34;x"');
    expect(html).not.toContain('<p>" onmouseover');
  });

  it('neutralises javascript: links built from text fields', async () => {
    const compiled = await compile(page('<a href="{{ phone }}">call</a>'));
    for (const phone of [
      'javascript:alert(1)',
      ' JavaScript:alert(1)',
      'java\tscript:x',
    ]) {
      const html = await renderPage(compiled, { phone }, options);
      expect(html).toContain('<a href="#">call</a>');
    }
    const ok = await renderPage(compiled, { phone: 'tel:+911234567' }, options);
    expect(ok).toContain('href="tel:+911234567"');
  });

  it('treats blank values and empty lists as missing', async () => {
    const compiled = await compile(
      page(
        '{% if venue %}V{% else %}no-venue{% endif %}|{% if events %}E{% else %}no-events{% endif %}|{% if showCountdown != false %}C{% endif %}|{{ brideName | or: "Bride" }}',
      ),
    );
    const html = await renderPage(
      compiled,
      { venue: '  ', events: [] },
      options,
    );
    expect(html).toContain('no-venue|no-events|C|Bride');
    const off = await renderPage(compiled, { showCountdown: false }, options);
    expect(off).not.toContain('|C|');
  });

  it('formats dates and times and resolves assets', async () => {
    const compiled = await compile(
      page(
        `{{ weddingDate | format_date }}|{{ weddingDate | format_date: "short" }}|{{ weddingDate | date_part: "year" }}|{{ 'flower.png' | asset_url }}|{{ 'missing.png' | asset_url }}|{{ phone | tel_href }}`,
      ),
    );
    const html = await renderPage(
      compiled,
      { weddingDate: '2027-02-14', phone: '+91 98765 43210' },
      options,
    );
    expect(html).toContain(
      'Sunday, 14 February 2027|Sun, 14 Feb|2027|https://cdn.example/templates/t1/abc-flower.png||tel:+919876543210',
    );
  });

  it('makes same-site photo paths absolute and drops unsafe ones', async () => {
    const compiled = await compile(page('<img src="{{ cover.url }}">'));
    const html = await renderPage(
      compiled,
      { cover: { url: '/api/v1/media/files/users/u/1.webp' } },
      { ...options, absolutize: (u) => `http://localhost:3000${u}` },
    );
    expect(html).toContain(
      'src="http://localhost:3000/api/v1/media/files/users/u/1.webp"',
    );
    const unsafe = await renderPage(
      compiled,
      { cover: { url: '//evil.example/x.png' } },
      options,
    );
    expect(unsafe).toContain('<img src="">');
  });

  it('adds the CSP, the data for scripts and, live, the link-preview tags', async () => {
    const compiled = await compile(page('<p>hi</p>'));
    const html = await renderPage(
      compiled,
      { brideName: '</script><b>' },
      {
        ...options,
        mode: 'live',
        live: {
          title: 'Aanya is getting married',
          description: 'Soon',
          url: 'https://aanya.example.com/',
          imageUrl: 'https://example.com/invite-og/aanya',
          allowIndex: false,
          footer: {
            text: 'Make your own invitation',
            href: 'https://example.com',
          },
        },
      },
    );
    const head = html.slice(html.indexOf('<head>'), html.indexOf('</head>'));
    expect(
      head.startsWith('<head><meta http-equiv="Content-Security-Policy"'),
    ).toBe(true);
    expect(head).toContain('<title>Aanya is getting married</title>');
    expect(head).toContain('<meta name="robots" content="noindex, nofollow">');
    expect(head).toContain('og:image');
    expect(head).not.toContain('wc-manifest');
    expect(head).toContain(
      '"brideName":"\\u003c/script\\u003e\\u003cb\\u003e"',
    );
    expect(html).toMatch(/Make your own invitation<\/a><\/p><\/body>/);
  });

  it('adds the scroll helper only to editor previews', async () => {
    const compiled = await compile(page('<p>hi</p>'));
    const preview = await renderPage(
      compiled,
      {},
      { ...options, mode: 'preview' },
    );
    expect(preview).toContain('wc:restore-scroll');
    const sample = await renderPage(compiled, {}, options);
    expect(sample).not.toContain('wc:restore-scroll');
  });
});

describe('helpers', () => {
  it('scriptJson escapes characters that could end a script', () => {
    expect(scriptJson({ a: '</script>&\u2028' })).toBe(
      '{"a":"\\u003c/script\\u003e\\u0026\\u2028"}',
    );
  });

  it('fillPattern writes dates out and drops dangling separators', () => {
    expect(
      fillPattern('{weddingDate} · {venue}', { weddingDate: '2027-02-14' }),
    ).toBe('Sunday, 14 February 2027');
  });

  it('buildCsp sandboxes header policies only', () => {
    const header = buildCsp(['https://cdn.example'], {
      sandbox: true,
      frameAncestors: [],
    });
    expect(header).toContain('sandbox allow-scripts');
    expect(header).toContain("frame-ancestors 'none'");
    expect(header).toContain("connect-src 'none'");
    expect(buildCsp(['https://cdn.example'], { sandbox: false })).not.toContain(
      'sandbox',
    );
  });
});

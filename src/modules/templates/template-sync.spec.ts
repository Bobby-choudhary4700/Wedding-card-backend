import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadStarterTemplates, TemplateFolderError } from './template-sync.js';

const manifest = (overrides: Record<string, unknown> = {}) => ({
  name: 'Royal Test',
  description: 'A test template used only by unit tests.',
  category: 'indian',
  priceInPaise: 99900,
  schema: {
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
  },
  defaultData: { brideName: 'Priya' },
  ...overrides,
});

const page = (
  m: unknown,
  body = '<h1>{{ brideName }}</h1>',
) => `<!doctype html><html><head><title>t</title>
<script type="application/json" id="wc-manifest">${typeof m === 'string' ? m : JSON.stringify(m)}</script>
</head><body>${body}</body></html>`;

let dir: string;

async function put(file: string, content: string) {
  await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
  await writeFile(path.join(dir, file), content);
}

async function problems(): Promise<string> {
  const error = await loadStarterTemplates(dir).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(TemplateFolderError);
  return (error as TemplateFolderError).problems.join('\n');
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'templates-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('loadStarterTemplates', () => {
  it('loads valid designs with their assets, skipping folders without a page', async () => {
    await put(
      'royal-test/template.html',
      page(manifest(), `<img src="{{ 'flower.png' | asset_url }}" alt="">`),
    );
    await put('royal-test/assets/flower.png', 'png');
    await put('royal-test/assets/thumbnail.webp', 'webp');
    await put('notes/readme.txt', 'not a design');
    const loaded = await loadStarterTemplates(dir);
    expect(loaded).toHaveLength(1);
    expect(loaded[0]).toMatchObject({
      slug: 'royal-test',
      manifest: { name: 'Royal Test', priceInPaise: 99900 },
    });
    expect(
      loaded[0].assets
        .map((a) => [a.name, a.mime])
        .sort((x, y) => x[0].localeCompare(y[0])),
    ).toEqual([
      ['flower.png', 'image/png'],
      ['thumbnail.webp', 'image/webp'],
    ]);
  });

  it('reports every problem across all designs at once', async () => {
    await put('broken-json/template.html', page('{ nope'));
    await put('Bad_Folder/template.html', page(manifest()));
    await put(
      'bad-default/template.html',
      page(manifest({ defaultData: { brideName: '' } })),
    );
    await put(
      'no-catalog/template.html',
      page(manifest({ name: undefined, priceInPaise: undefined })),
    );
    await put(
      'unknown-field/template.html',
      page(manifest(), '<p>{{ groomName }}</p>'),
    );
    await put(
      'missing-asset/template.html',
      page(manifest(), `<img src="{{ 'gone.png' | asset_url }}" alt="">`),
    );
    await put('bad-asset/template.html', page(manifest()));
    await put('bad-asset/assets/run.exe', 'x');

    const text = await problems();
    expect(text).toMatch(/broken-json: The manifest isn't valid JSON/);
    expect(text).toMatch(/Bad_Folder: the folder name is the design slug/);
    expect(text).toMatch(/bad-default: Manifest → defaultData/);
    expect(text).toMatch(/no-catalog: the manifest needs name, priceInPaise/);
    expect(text).toMatch(/unknown-field: \{\{ groomName \}\}/);
    expect(text).toMatch(/missing-asset: Asset "gone\.png" isn't uploaded/);
    expect(text).toMatch(/bad-asset: assets\/run\.exe: unsupported/);
  });

  it('checks share placeholders against the design fields', async () => {
    await put(
      'share-tpl/template.html',
      page(
        manifest({
          share: {
            title: '{brideName} is getting married',
            slug: '{groomName}',
          },
        }),
      ),
    );
    expect(await problems()).toMatch(
      /share\.slug: \{groomName\} is not a text, date, time or select field/,
    );
  });

  it('fails clearly when the directory is missing', async () => {
    await expect(loadStarterTemplates(path.join(dir, 'nope'))).rejects.toThrow(
      /templates directory not found/,
    );
  });
});

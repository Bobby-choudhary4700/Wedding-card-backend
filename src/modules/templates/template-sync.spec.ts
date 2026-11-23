import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadManifests, ManifestError } from './template-sync.js';

const manifest = (overrides: Record<string, unknown> = {}) => ({
  componentKey: 'royal-test',
  slug: 'royal-test',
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

let dir: string;

async function put(folder: string, content: unknown, file = 'manifest.json') {
  await mkdir(path.join(dir, folder), { recursive: true });
  await writeFile(
    path.join(dir, folder, file),
    typeof content === 'string' ? content : JSON.stringify(content),
  );
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'templates-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('loadManifests', () => {
  it('loads valid manifests, skips folders without one and finds thumbnails', async () => {
    await put('royal-test', manifest());
    await put('royal-test', 'img', 'thumbnail.webp');
    await put('shared', 'export {}', 'index.ts');
    const loaded = await loadManifests(dir);
    expect(loaded).toHaveLength(1);
    expect(loaded[0].manifest.tags).toEqual([]); // default applied
    expect(loaded[0].thumbnailFile).toMatch(/thumbnail\.webp$/);
  });

  it('reports every problem across all manifests at once', async () => {
    await put('broken-json', '{ nope');
    await put('wrong-folder', manifest({ componentKey: 'royal-test' }));
    await put(
      'bad-default',
      manifest({
        componentKey: 'bad-default',
        slug: 'bad',
        defaultData: { brideName: '' },
      }),
    );
    await put(
      'bad-category',
      manifest({
        componentKey: 'bad-category',
        slug: 'cat',
        category: 'gothic',
      }),
    );

    const error = await loadManifests(dir).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ManifestError);
    const text = (error as ManifestError).problems.join('\n');
    expect(text).toMatch(/broken-json\/manifest\.json: not valid JSON/);
    expect(text).toMatch(
      /componentKey "royal-test" must match its folder name/,
    );
    expect(text).toMatch(
      /bad-default\/manifest\.json → defaultData\.brideName/,
    );
    expect(text).toMatch(/bad-category\/manifest\.json → category/);
  });

  it('checks share placeholders against the design fields', async () => {
    await put(
      'share-tpl',
      manifest({
        componentKey: 'share-tpl',
        slug: 'share-tpl',
        share: { title: '{brideName} is getting married', slug: '{groomName}' },
      }),
    );
    await expect(loadManifests(dir)).rejects.toThrow(
      /share\.slug: \{groomName\} is not a text, date, time or select field/,
    );
  });

  it('rejects duplicate slugs', async () => {
    await put('one-tpl', manifest({ componentKey: 'one-tpl', slug: 'same' }));
    await put('two-tpl', manifest({ componentKey: 'two-tpl', slug: 'same' }));
    await expect(loadManifests(dir)).rejects.toThrow(
      /slug "same" is used by both/,
    );
  });

  it('fails clearly when the directory is missing', async () => {
    await expect(loadManifests(path.join(dir, 'nope'))).rejects.toThrow(
      /templates directory not found/,
    );
  });
});

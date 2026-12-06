import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { Prisma, type PrismaClient } from '../../generated/prisma/client.js';
import { THUMBNAIL_NAME, assetKey, assetType } from './template-assets.js';
import { analyzeTemplate } from './template-html.js';
import {
  templateSlugSchema,
  type TemplateManifest,
} from './template-manifest.js';

/**
 * The starter designs that live in this repo, under templates/<slug>/:
 *   template.html   the page, with its manifest block
 *   assets/         files it uses ({{ 'name' | asset_url }}), thumbnail.* included
 *
 * Plain functions rather than a Nest provider, so `pnpm db:seed` and
 * `pnpm templates:check` can use them without booting the app. Designs added
 * in the admin dashboard don't live here and are never touched by the seed.
 */

export interface StarterTemplate {
  slug: string;
  dir: string;
  html: string;
  manifest: TemplateManifest & {
    name: string;
    description: string;
    category: string;
    priceInPaise: number;
  };
  assets: { name: string; file: string; mime: string }[];
}

export class TemplateFolderError extends Error {
  constructor(readonly problems: string[]) {
    super(
      `Invalid starter designs:\n${problems.map((p) => `  - ${p}`).join('\n')}`,
    );
    this.name = 'TemplateFolderError';
  }
}

/**
 * Reads and checks every design under `templatesDir`. All problems are
 * collected and thrown together, so one run shows everything to fix. A
 * starter must be complete: catalog fields set and every asset present.
 */
export async function loadStarterTemplates(
  templatesDir: string,
): Promise<StarterTemplate[]> {
  if (!existsSync(templatesDir)) {
    throw new TemplateFolderError([
      `templates directory not found: ${templatesDir}`,
    ]);
  }
  const problems: string[] = [];
  const loaded: StarterTemplate[] = [];

  for (const entry of await readdir(templatesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(templatesDir, entry.name);
    const htmlPath = path.join(dir, 'template.html');
    if (!existsSync(htmlPath)) continue;
    const slug = entry.name;
    const report = (message: string) => problems.push(`${slug}: ${message}`);

    if (!templateSlugSchema.safeParse(slug).success) {
      report(
        'the folder name is the design slug: lowercase letters, numbers and single hyphens',
      );
      continue;
    }

    const assets: StarterTemplate['assets'] = [];
    const assetsDir = path.join(dir, 'assets');
    if (existsSync(assetsDir)) {
      for (const file of await readdir(assetsDir, { withFileTypes: true })) {
        if (!file.isFile()) continue;
        const type = assetType(file.name);
        if (!type) {
          report(`assets/${file.name}: unsupported file name or type`);
          continue;
        }
        assets.push({
          name: file.name,
          file: path.join(assetsDir, file.name),
          mime: type.mime,
        });
      }
    }

    const html = await readFile(htmlPath, 'utf8');
    const result = await analyzeTemplate(
      html,
      assets.map((a) => a.name),
    );
    if (!result.ok) {
      result.problems.forEach(report);
      continue;
    }
    result.warnings.forEach(report);
    const m = result.compiled.manifest;
    const missing = (
      ['name', 'description', 'category', 'priceInPaise'] as const
    ).filter((k) => m[k] === undefined);
    if (missing.length > 0) {
      report(
        `the manifest needs ${missing.join(', ')} (starter designs are created from it)`,
      );
      continue;
    }
    loaded.push({
      slug,
      dir,
      html,
      manifest: m as StarterTemplate['manifest'],
      assets,
    });
  }

  if (problems.length > 0) throw new TemplateFolderError(problems);
  return loaded;
}

export interface AssetStore {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  delete(key: string): Promise<void>;
}

/**
 * Upserts each starter design by slug.
 *
 * - **Code** (always synced): the HTML and what's derived from it (schema,
 *   sample data, share text), the assets, and the thumbnail.
 * - **Catalog** (name, description, category, tags, price, order, SEO
 *   text): taken from the manifest only when the design is first created.
 *   After that the admin dashboard owns them, so a later seed never undoes
 *   an admin's edit. `resetCatalog` (SEED_RESET_CATALOG=1) copies them again.
 *   New designs start visible.
 *
 * Designs missing from the folder are left alone: purchased invitations may
 * use them. Hide them in the admin dashboard instead.
 */
export async function syncTemplates(
  prisma: PrismaClient,
  templates: StarterTemplate[],
  store: AssetStore,
  options: { resetCatalog?: boolean } = {},
): Promise<{ created: string[]; updated: string[] }> {
  const created: string[] = [];
  const updated: string[] = [];

  for (const t of templates) {
    const m = t.manifest;
    const codeOwned = {
      html: t.html,
      schema: m.schema,
      schemaVersion: m.schema.version,
      defaultData: m.defaultData as Prisma.InputJsonValue,
      share: m.share ?? Prisma.DbNull,
    };
    const catalog = {
      name: m.name,
      description: m.description,
      category: m.category,
      tags: (m.tags ?? []).map((tag) => tag.toLowerCase()),
      priceInPaise: m.priceInPaise,
      sortOrder: m.sortOrder ?? 0,
      seoTitle: m.seoTitle ?? null,
      seoDescription: m.seoDescription ?? null,
    };
    const existing = await prisma.template.findUnique({
      where: { slug: t.slug },
      select: { id: true },
    });
    const template = existing
      ? await prisma.template.update({
          where: { id: existing.id },
          data: options.resetCatalog ? { ...codeOwned, ...catalog } : codeOwned,
        })
      : await prisma.template.create({
          data: { slug: t.slug, ...codeOwned, ...catalog, isActive: true },
        });
    (existing ? updated : created).push(t.slug);

    // Assets: upload new or changed files, drop ones no longer in the folder.
    const stored = await prisma.templateAsset.findMany({
      where: { templateId: template.id },
    });
    const byName = new Map(stored.map((a) => [a.name, a]));
    let thumbnailKey: string | null = null;
    for (const asset of t.assets) {
      const body = await readFile(asset.file);
      const key = assetKey(template.id, asset.name, body);
      const current = byName.get(asset.name);
      if (current?.key !== key) {
        await store.put(key, body, asset.mime);
        await prisma.templateAsset.upsert({
          where: {
            templateId_name: { templateId: template.id, name: asset.name },
          },
          create: {
            templateId: template.id,
            name: asset.name,
            key,
            mimeType: asset.mime,
            sizeBytes: body.length,
          },
          update: { key, mimeType: asset.mime, sizeBytes: body.length },
        });
        if (current) await store.delete(current.key).catch(() => undefined);
      }
      byName.delete(asset.name);
      if (THUMBNAIL_NAME.test(asset.name)) thumbnailKey = key;
    }
    for (const gone of byName.values()) {
      await prisma.templateAsset.delete({ where: { id: gone.id } });
      await store.delete(gone.key).catch(() => undefined);
    }
    await prisma.template.update({
      where: { id: template.id },
      data: { thumbnailKey },
    });
  }
  return { created, updated };
}

/** TEMPLATES_DIR, default ./templates (this repo). */
export function defaultTemplatesDir(cwd = process.cwd()): string {
  return path.resolve(cwd, process.env.TEMPLATES_DIR ?? 'templates');
}

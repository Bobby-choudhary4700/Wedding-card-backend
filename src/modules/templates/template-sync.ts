import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { Prisma, type PrismaClient } from '../../generated/prisma/client.js';
import {
  templateManifestSchema,
  type TemplateManifest,
} from './template-manifest.js';

/**
 * Loading and syncing template manifests from the frontend repo
 * (src/templates/<componentKey>/manifest.json). It's plain functions rather
 * than a Nest provider, so the seed and the check script can use it without
 * booting the app.
 */

export interface LoadedTemplate {
  dir: string;
  manifest: TemplateManifest;
  /** A thumbnail image next to the manifest, if there is one. */
  thumbnailFile: string | null;
}

const THUMBNAIL_NAMES = ['thumbnail.webp', 'thumbnail.png', 'thumbnail.jpg'];

export class ManifestError extends Error {
  constructor(readonly problems: string[]) {
    super(
      `Invalid template manifests:\n${problems.map((p) => `  - ${p}`).join('\n')}`,
    );
    this.name = 'ManifestError';
  }
}

/**
 * Reads and validates every manifest under `templatesDir`. All problems are
 * collected and thrown together, so one run shows everything to fix.
 */
export async function loadManifests(
  templatesDir: string,
): Promise<LoadedTemplate[]> {
  if (!existsSync(templatesDir)) {
    throw new ManifestError([`templates directory not found: ${templatesDir}`]);
  }
  const entries = await readdir(templatesDir, { withFileTypes: true });
  const problems: string[] = [];
  const loaded: LoadedTemplate[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(templatesDir, entry.name);
    const manifestPath = path.join(dir, 'manifest.json');
    if (!existsSync(manifestPath)) continue; // shared helpers folder, etc.

    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(manifestPath, 'utf8'));
    } catch (error) {
      problems.push(
        `${entry.name}/manifest.json: not valid JSON (${(error as Error).message})`,
      );
      continue;
    }

    const result = templateManifestSchema.safeParse(raw);
    if (!result.success) {
      for (const issue of result.error.issues) {
        problems.push(
          `${entry.name}/manifest.json → ${issue.path.join('.') || '(root)'}: ${issue.message}`,
        );
      }
      continue;
    }
    if (result.data.componentKey !== entry.name) {
      problems.push(
        `${entry.name}/manifest.json: componentKey "${result.data.componentKey}" must match its folder name`,
      );
      continue;
    }

    const thumbnail = THUMBNAIL_NAMES.map((n) => path.join(dir, n)).find((p) =>
      existsSync(p),
    );
    loaded.push({
      dir,
      manifest: result.data,
      thumbnailFile: thumbnail ?? null,
    });
  }

  const slugs = new Map<string, string>();
  for (const { manifest } of loaded) {
    const other = slugs.get(manifest.slug);
    if (other)
      problems.push(
        `slug "${manifest.slug}" is used by both ${other} and ${manifest.componentKey}`,
      );
    slugs.set(manifest.slug, manifest.componentKey);
  }

  if (problems.length > 0) throw new ManifestError(problems);
  return loaded;
}

/**
 * Upserts each template by componentKey.
 *
 * Fields are owned by one side or the other:
 * - **Code** (always synced): slug, schema, sample data and share text,
 *   because they must match the React component, plus the thumbnail.
 * - **Catalog** (name, description, category, tags, price, order,
 *   visibility, SEO text): taken from the manifest only when a template is
 *   first created. After that the admin dashboard owns them, so a later
 *   seed never undoes an admin's edit. `resetCatalog` (SEED_RESET_CATALOG=1)
 *   overwrites them from the manifests again.
 *
 * Templates missing from the manifests are left alone, because purchased
 * invitations may still reference them. Hide them in the admin dashboard
 * instead of deleting the folder.
 */
export async function syncTemplates(
  prisma: PrismaClient,
  templates: LoadedTemplate[],
  thumbnailKeys: Map<string, string> = new Map(),
  options: { resetCatalog?: boolean } = {},
): Promise<{ created: string[]; updated: string[] }> {
  const created: string[] = [];
  const updated: string[] = [];

  for (const { manifest: m } of templates) {
    const codeOwned = {
      slug: m.slug,
      schema: m.schema,
      schemaVersion: m.schema.version,
      defaultData: m.defaultData as object,
      share: m.share ?? Prisma.DbNull,
      ...(thumbnailKeys.has(m.componentKey) && {
        thumbnailKey: thumbnailKeys.get(m.componentKey),
      }),
    };
    const catalog = {
      name: m.name,
      description: m.description,
      category: m.category,
      tags: m.tags.map((t) => t.toLowerCase()),
      priceInPaise: m.priceInPaise,
      sortOrder: m.sortOrder,
      isActive: m.isActive,
      seoTitle: m.seoTitle ?? null,
      seoDescription: m.seoDescription ?? null,
    };
    const existing = await prisma.template.findUnique({
      where: { componentKey: m.componentKey },
      select: { id: true },
    });
    if (existing) {
      await prisma.template.update({
        where: { id: existing.id },
        data: options.resetCatalog ? { ...codeOwned, ...catalog } : codeOwned,
      });
      updated.push(m.componentKey);
    } else {
      await prisma.template.create({
        data: { componentKey: m.componentKey, ...codeOwned, ...catalog },
      });
      created.push(m.componentKey);
    }
  }
  return { created, updated };
}

export function defaultTemplatesDir(cwd = process.cwd()): string {
  return path.resolve(
    cwd,
    process.env.TEMPLATES_DIR ?? '../Wedding-Card/src/templates',
  );
}

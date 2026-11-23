/**
 * Seeds data the app needs in every environment.
 * Run with `pnpm db:seed`. It's safe to run repeatedly (it upserts).
 *
 * - Templates: synced from the frontend's manifests (TEMPLATES_DIR, default
 *   ../Wedding-Card/src/templates). Thumbnails are uploaded to R2 when R2 is configured.
 * - Admin user: from ADMIN_EMAIL / ADMIN_PASSWORD (skipped if unset).
 */
import 'dotenv/config';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { hash } from '@node-rs/argon2';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { createR2Client } from '../src/modules/storage/r2-client.js';
import {
  defaultTemplatesDir,
  loadManifests,
  syncTemplates,
  type LoadedTemplate,
} from '../src/modules/templates/template-sync.js';

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

const CONTENT_TYPES: Record<string, string> = {
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
};

/** Uploads thumbnails and returns componentKey → object key. Skipped without R2. */
async function uploadThumbnails(
  templates: LoadedTemplate[],
): Promise<Map<string, string>> {
  const keys = new Map<string, string>();
  const withThumb = templates.filter((t) => t.thumbnailFile);
  if (withThumb.length === 0) return keys;

  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET } =
    process.env;
  if (
    !R2_ACCOUNT_ID ||
    !R2_ACCESS_KEY_ID ||
    !R2_SECRET_ACCESS_KEY ||
    !R2_BUCKET
  ) {
    console.log(
      `  (R2 not configured: ${withThumb.length} thumbnail(s) not uploaded)`,
    );
    return keys;
  }
  const client = createR2Client({
    accountId: R2_ACCOUNT_ID,
    accessKeyId: R2_ACCESS_KEY_ID,
    secretAccessKey: R2_SECRET_ACCESS_KEY,
    bucket: R2_BUCKET,
  });
  for (const t of withThumb) {
    const file = t.thumbnailFile!;
    const ext = path.extname(file);
    const body = await readFile(file);
    // A content hash in the key makes it safe to cache forever.
    const digest = createHash('sha256').update(body).digest('hex').slice(0, 12);
    const key = `templates/${t.manifest.componentKey}/thumbnail-${digest}${ext}`;
    await client.send(
      new PutObjectCommand({
        Bucket: R2_BUCKET,
        Key: key,
        Body: body,
        ContentType: CONTENT_TYPES[ext] ?? 'application/octet-stream',
        CacheControl: 'public, max-age=31536000, immutable',
      }),
    );
    keys.set(t.manifest.componentKey, key);
  }
  return keys;
}

async function seedTemplates(): Promise<void> {
  const dir = defaultTemplatesDir();
  const templates = await loadManifests(dir);
  const thumbnails = await uploadThumbnails(templates);
  // Name, price, visibility etc. belong to the admin dashboard once a
  // design exists. SEED_RESET_CATALOG=1 copies them from the manifests again.
  const resetCatalog = process.env.SEED_RESET_CATALOG === '1';
  const { created, updated } = await syncTemplates(
    prisma,
    templates,
    thumbnails,
    { resetCatalog },
  );
  console.log(
    `• Templates from ${dir}: ${created.length} created, ${updated.length} updated` +
      (created.length + updated.length
        ? ` (${[...created, ...updated].join(', ')})`
        : '') +
      (updated.length && !resetCatalog
        ? '. Catalog fields of existing designs were kept (SEED_RESET_CATALOG=1 overwrites them).'
        : ''),
  );
}

async function seedAdmin(): Promise<void> {
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !password) {
    console.log(
      '• Admin: skipped (set ADMIN_EMAIL and ADMIN_PASSWORD to create one)',
    );
    return;
  }
  if (password.length < 12) {
    throw new Error('ADMIN_PASSWORD must be at least 12 characters');
  }
  const passwordHash = await hash(password);
  await prisma.user.upsert({
    where: { email },
    create: {
      email,
      name: 'Admin',
      role: 'ADMIN',
      passwordHash,
      emailVerified: new Date(),
    },
    // Re-running the seed promotes the account and resets its password.
    update: { role: 'ADMIN', passwordHash },
  });
  console.log(`• Admin: ${email} is ready`);
}

try {
  await seedTemplates();
  await seedAdmin();
} finally {
  await prisma.$disconnect();
}

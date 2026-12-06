/**
 * Seeds data the app needs in every environment.
 * Run with `pnpm db:seed`. It's safe to run repeatedly (it upserts).
 *
 * - Starter designs: synced from templates/<slug>/ in this repo
 *   (TEMPLATES_DIR). Their assets go to R2, or to the local uploads folder
 *   in development. Designs added in the admin dashboard are never touched.
 * - Admin user: from ADMIN_EMAIL / ADMIN_PASSWORD (skipped if unset).
 */
import 'dotenv/config';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DeleteObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { hash } from '@node-rs/argon2';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { createR2Client } from '../src/modules/storage/r2-client.js';
import {
  defaultTemplatesDir,
  loadStarterTemplates,
  syncTemplates,
  type AssetStore,
} from '../src/modules/templates/template-sync.js';

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

/** R2 when configured; otherwise the local uploads folder (development only), like MediaService. */
function assetStore(): AssetStore {
  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET } =
    process.env;
  if (R2_ACCOUNT_ID && R2_ACCESS_KEY_ID && R2_SECRET_ACCESS_KEY && R2_BUCKET) {
    const client = createR2Client({
      accountId: R2_ACCOUNT_ID,
      accessKeyId: R2_ACCESS_KEY_ID,
      secretAccessKey: R2_SECRET_ACCESS_KEY,
      bucket: R2_BUCKET,
    });
    return {
      async put(key, body, contentType) {
        await client.send(
          new PutObjectCommand({
            Bucket: R2_BUCKET,
            Key: key,
            Body: body,
            ContentType: contentType,
            CacheControl: 'public, max-age=31536000, immutable',
          }),
        );
      },
      async delete(key) {
        await client.send(new DeleteObjectCommand({ Bucket: R2_BUCKET, Key: key }));
      },
    };
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('R2 is required in production (design assets)');
  }
  const root = path.resolve(process.env.LOCAL_UPLOADS_DIR || 'uploads');
  const local = (key: string) => {
    const file = path.resolve(root, key);
    if (!file.startsWith(root + path.sep)) throw new Error(`Bad key ${key}`);
    return file;
  };
  console.log(`  (R2 not configured: design assets go to ${root})`);
  return {
    async put(key, body) {
      await mkdir(path.dirname(local(key)), { recursive: true });
      await writeFile(local(key), body);
    },
    async delete(key) {
      await rm(local(key), { force: true });
    },
  };
}

async function seedTemplates(): Promise<void> {
  const dir = defaultTemplatesDir();
  const templates = await loadStarterTemplates(dir);
  // Name, price, visibility etc. belong to the admin dashboard once a
  // design exists. SEED_RESET_CATALOG=1 copies them from the manifests again.
  const resetCatalog = process.env.SEED_RESET_CATALOG === '1';
  const { created, updated } = await syncTemplates(
    prisma,
    templates,
    assetStore(),
    { resetCatalog },
  );
  console.log(
    `• Designs from ${dir}: ${created.length} created, ${updated.length} updated` +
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

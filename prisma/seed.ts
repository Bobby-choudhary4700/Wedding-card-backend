/**
 * Seeds data that the app needs in every environment.
 * Run with `pnpm db:seed`. It's safe to run repeatedly (it upserts).
 *
 * - Admin user: from ADMIN_EMAIL / ADMIN_PASSWORD (skipped if unset).
 */
import 'dotenv/config';
import { hash } from '@node-rs/argon2';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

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
  await seedAdmin();
} finally {
  await prisma.$disconnect();
}

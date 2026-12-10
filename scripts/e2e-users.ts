/**
 * Helpers for the frontend's browser tests (Playwright), which create real
 * accounts through the API. Only ever touches `@e2e.test` accounts, the same
 * throwaway domain the backend's e2e tests use.
 *
 *   pnpm e2e-users promote <name>@e2e.test   make a test account an admin
 *   pnpm e2e-users cleanup                   delete every test account
 *
 * `cleanup` is what `deleteTestUsers()` in test/utils/test-app.ts does.
 * Refuses to run with NODE_ENV=production.
 */
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';

const TEST_EMAIL_DOMAIN = 'e2e.test';

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to run with NODE_ENV=production');
  }
  const [command, email] = process.argv.slice(2);
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  try {
    if (command === 'promote') {
      const address = email?.trim().toLowerCase() ?? '';
      if (!address.endsWith(`@${TEST_EMAIL_DOMAIN}`)) {
        throw new Error(`Only @${TEST_EMAIL_DOMAIN} accounts can be promoted`);
      }
      const { count } = await prisma.user.updateMany({
        where: { email: address, deletedAt: null },
        data: { role: 'ADMIN' },
      });
      if (count === 0) throw new Error(`No test account ${address}`);
      console.log(`Promoted ${address} to ADMIN`);
    } else if (command === 'cleanup') {
      const users = { email: { endsWith: `@${TEST_EMAIL_DOMAIN}` } };
      await prisma.media.deleteMany({ where: { user: users } });
      await prisma.invitation.deleteMany({ where: { user: users } });
      await prisma.order.deleteMany({ where: { user: users } });
      const { count } = await prisma.user.deleteMany({ where: users });
      console.log(`Deleted ${count} test account(s)`);
    } else {
      throw new Error(
        'Usage: pnpm e2e-users promote <name>@e2e.test | pnpm e2e-users cleanup',
      );
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});

/**
 * Helpers for the frontend's browser tests (Playwright), which create real
 * accounts through the API. Only ever touches `@e2e.test` accounts, the same
 * throwaway domain the backend's e2e tests use.
 *
 *   pnpm e2e-users promote <name>@e2e.test     make a test account an admin
 *   pnpm e2e-users paid-order <name>@e2e.test  give it a paid order (prints the id)
 *   pnpm e2e-users published-invitation <name>@e2e.test
 *                                              a paid order with a live invitation
 *                                              (prints "<invitation id> <slug>")
 *   pnpm e2e-users cleanup                     delete every test account
 *
 * `paid-order` is a fixture for the receipt pages: the browser tests can't
 * pay through Razorpay. It writes the order directly, with a `WC-TEST-…`
 * receipt number, so it never uses up a real receipt number and doesn't go
 * through OrdersService.fulfil (no invitation is created).
 * `published-invitation` does the same and adds a published invitation with
 * the design's sample content, at the link `e2e-<random>`.
 *
 * `cleanup` is what `deleteTestUsers()` in test/utils/test-app.ts does.
 * Refuses to run with NODE_ENV=production.
 */
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomBytes } from 'node:crypto';
import { PrismaClient } from '../src/generated/prisma/client.js';

const TEST_EMAIL_DOMAIN = 'e2e.test';

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to run with NODE_ENV=production');
  }
  const [command, email] = process.argv.slice(2);
  const address = email?.trim().toLowerCase() ?? '';
  const requireTestAddress = () => {
    if (!address.endsWith(`@${TEST_EMAIL_DOMAIN}`)) {
      throw new Error(`Only @${TEST_EMAIL_DOMAIN} accounts can be used`);
    }
  };
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  try {
    if (command === 'promote') {
      requireTestAddress();
      const { count } = await prisma.user.updateMany({
        where: { email: address, deletedAt: null },
        data: { role: 'ADMIN' },
      });
      if (count === 0) throw new Error(`No test account ${address}`);
      console.log(`Promoted ${address} to ADMIN`);
    } else if (command === 'paid-order' || command === 'published-invitation') {
      requireTestAddress();
      const user = await prisma.user.findFirst({
        where: { email: address, deletedAt: null },
      });
      if (!user) throw new Error(`No test account ${address}`);
      const template = await prisma.template.findFirst({
        orderBy: { sortOrder: 'asc' },
      });
      if (!template) throw new Error('No designs: run pnpm db:seed first');
      const id = randomBytes(6).toString('hex');
      const order = await prisma.order.create({
        data: {
          userId: user.id,
          templateId: template.id,
          amountInPaise: template.priceInPaise,
          status: 'PAID',
          razorpayOrderId: `order_e2e${id}`,
          razorpayPaymentId: `pay_e2e${id}`,
          paidAt: new Date(),
          receiptNumber: `WC-TEST-${id}`,
          paymentMethod: 'UPI',
        },
      });
      if (command === 'published-invitation') {
        const invitation = await prisma.invitation.create({
          data: {
            userId: user.id,
            orderId: order.id,
            templateId: template.id,
            slug: `e2e-${id}`,
            title: 'E2E test invitation',
            data: template.defaultData ?? {},
            status: 'PUBLISHED',
            publishedAt: new Date(),
          },
        });
        console.log(`${invitation.id} ${invitation.slug}`);
      } else {
        // The browser tests read the id from the last line.
        console.log(order.id);
      }
    } else if (command === 'cleanup') {
      const users = { email: { endsWith: `@${TEST_EMAIL_DOMAIN}` } };
      // Test admins' log entries first: the log refuses to lose an admin's history.
      await prisma.adminAction.deleteMany({ where: { admin: users } });
      await prisma.media.deleteMany({ where: { user: users } });
      await prisma.invitation.deleteMany({ where: { user: users } });
      await prisma.order.deleteMany({ where: { user: users } });
      const { count } = await prisma.user.deleteMany({ where: users });
      console.log(`Deleted ${count} test account(s)`);
    } else {
      throw new Error(
        'Usage: pnpm e2e-users promote|paid-order|published-invitation <name>@e2e.test | pnpm e2e-users cleanup',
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

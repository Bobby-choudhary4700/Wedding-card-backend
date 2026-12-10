import { Injectable, type Type } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/app.setup.js';
import {
  MailService,
  type MailMessage,
} from '../../src/modules/mail/mail.service.js';
import {
  PaymentGateway,
  type CreateGatewayOrder,
  type CreateGatewayRefund,
  type GatewayOrder,
  type GatewayPayment,
  type GatewayRefund,
} from '../../src/modules/payments/razorpay.gateway.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';

/** Offline stand-in for Razorpay's Orders API. It records what it was asked. */
@Injectable()
export class FakePaymentGateway extends PaymentGateway {
  readonly created: CreateGatewayOrder[] = [];
  enabled = true;

  get isEnabled(): boolean {
    return this.enabled;
  }

  get keyId(): string {
    return 'rzp_test_e2e';
  }

  createOrder(input: CreateGatewayOrder): Promise<GatewayOrder> {
    this.created.push(input);
    return Promise.resolve({
      id: `order_e2e${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
    });
  }

  /** Every refund request, including repeats. */
  readonly refundCalls: CreateGatewayRefund[] = [];
  /** Like Razorpay: one refund per idempotency key, however often it's asked. */
  private readonly refundsByKey = new Map<string, GatewayRefund>();

  refundPayment(input: CreateGatewayRefund): Promise<GatewayRefund> {
    this.refundCalls.push(input);
    let refund = this.refundsByKey.get(input.idempotencyKey);
    if (!refund) {
      refund = {
        id: `rfnd_e2e${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
        status: 'processed',
      };
      this.refundsByKey.set(input.idempotencyKey, refund);
    }
    return Promise.resolve(refund);
  }

  /** What fetchPayment answers; set to null to simulate Razorpay being unreachable. */
  payment: GatewayPayment | null = {
    method: 'card',
    card: { network: 'Visa', last4: '1111' },
  };

  fetchPayment(): Promise<GatewayPayment | null> {
    return Promise.resolve(this.payment);
  }
}

/** Records emails instead of sending or logging them. */
@Injectable()
export class CapturingMailService extends MailService {
  readonly sent: MailMessage[] = [];

  protected override send(message: MailMessage): Promise<void> {
    this.sent.push(message);
    return Promise.resolve();
  }

  /** The `token` query param from the most recent email to `to`. */
  lastTokenFor(to: string): string | undefined {
    const mail = this.sent.filter((m) => m.to === to).at(-1);
    return mail?.text.match(/token=([\w-]+)/)?.[1];
  }
}

export interface TestApp {
  app: NestExpressApplication;
  mail: CapturingMailService;
  prisma: PrismaService;
  gateway: FakePaymentGateway;
}

/** The real AppModule + configureApp, with mail captured and optional extra controllers. */
export async function createTestApp(
  extraControllers: Type[] = [],
): Promise<TestApp> {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
    controllers: extraControllers,
  })
    .overrideProvider(MailService)
    .useClass(CapturingMailService)
    .overrideProvider(PaymentGateway)
    .useClass(FakePaymentGateway)
    .compile();

  // rawBody, as in main.ts: webhook signatures need the exact bytes.
  const app = moduleRef.createNestApplication<NestExpressApplication>({
    rawBody: true,
  });
  configureApp(app);
  await app.init();

  return {
    app,
    mail: app.get(MailService) as CapturingMailService,
    prisma: app.get(PrismaService),
    gateway: app.get(PaymentGateway) as FakePaymentGateway,
  };
}

/** Every e2e user gets an address on this domain, so cleanup only touches test data. */
export const TEST_EMAIL_DOMAIN = 'e2e.test';

export function testEmail(label: string): string {
  return `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@${TEST_EMAIL_DOMAIN}`;
}

/** Deletes test users and their purchases (orders and invitations block user deletion). */
export async function deleteTestUsers(prisma: PrismaService): Promise<void> {
  const users = { email: { endsWith: `@${TEST_EMAIL_DOMAIN}` } };
  // Test admins' log entries first: the log refuses to lose an admin's history.
  await prisma.adminAction.deleteMany({ where: { admin: users } });
  await prisma.media.deleteMany({ where: { user: users } });
  await prisma.invitation.deleteMany({ where: { user: users } });
  await prisma.order.deleteMany({ where: { user: users } });
  await prisma.user.deleteMany({ where: users });
}

/** Parses Set-Cookie headers into { name: { value, attributes } }. */
export function parseSetCookies(
  header: string | string[] | undefined,
): Record<string, { value: string; attributes: string }> {
  const list = Array.isArray(header) ? header : header ? [header] : [];
  return Object.fromEntries(
    list.map((line) => {
      const [pair, ...attrs] = line.split(';');
      const eq = pair.indexOf('=');
      return [
        pair.slice(0, eq).trim(),
        {
          value: decodeURIComponent(pair.slice(eq + 1)),
          attributes: attrs.join(';'),
        },
      ];
    }),
  );
}

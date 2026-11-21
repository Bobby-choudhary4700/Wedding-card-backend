import { Injectable, type Type } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/app.setup.js';
import {
  MailService,
  type MailMessage,
} from '../../src/modules/mail/mail.service.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';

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
    .compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.init();

  return {
    app,
    mail: app.get(MailService) as CapturingMailService,
    prisma: app.get(PrismaService),
  };
}

/** Every e2e user gets an address on this domain, so cleanup only touches test data. */
export const TEST_EMAIL_DOMAIN = 'e2e.test';

export function testEmail(label: string): string {
  return `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@${TEST_EMAIL_DOMAIN}`;
}

export async function deleteTestUsers(prisma: PrismaService): Promise<void> {
  await prisma.user.deleteMany({
    where: { email: { endsWith: `@${TEST_EMAIL_DOMAIN}` } },
  });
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

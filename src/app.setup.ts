import {
  BadRequestException,
  StandardSchemaValidationPipe,
  VersioningType,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { AppLogger } from './common/app-logger.js';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter.js';
import { requestContextMiddleware } from './common/request-context.js';
import { jsonSizeGuard, sameOriginWrites } from './common/request-guards.js';
import type { Env } from './config/env.schema.js';

/**
 * App-wide HTTP setup. main.ts and the e2e tests both call it, so the tests
 * run against exactly the configuration that ships to production.
 */
export function configureApp(app: NestExpressApplication): void {
  const config = app.get<ConfigService<Env, true>>(ConfigService);

  const nodeEnv = config.get('NODE_ENV', { infer: true });
  // Our own browser apps: the website and (if configured) the admin app.
  const appUrls = [
    config.get('FRONTEND_URL', { infer: true }),
    config.get('ADMIN_URL', { infer: true }),
  ].filter((url): url is string => Boolean(url));
  app.useLogger(new AppLogger(config.get('LOG_FORMAT', { infer: true })));

  // So req.ip is the real client behind the Next.js rewrite or a load balancer.
  app.set(
    'trust proxy',
    parseTrustProxy(config.get('TRUST_PROXY', { infer: true })),
  );
  // First, so every later step (and every log line) has the request id.
  app.use(requestContextMiddleware({ accessLog: nodeEnv !== 'test' }));
  // Security headers. The API only returns JSON, redirects and (in
  // development) photos fetched through the same-origin /api rewrite, so the
  // strict defaults fit as they are.
  app.use(helmet());
  app.use(cookieParser());
  // Body size: editor saves can exceed express's 100 kB default (the service
  // caps content at 200 kB), and admins send design HTML (up to 600 kB).
  // The parser allows the larger size; this guard keeps everything else at 256 kB.
  app.use(jsonSizeGuard);
  app.useBodyParser('json', { limit: '1mb' });
  // Same-site requests can come from invitation subdomains, so SameSite
  // cookies alone aren't a CSRF defence any more: writes must come from our apps.
  app.use(sameOriginWrites(appUrls));

  // Routes are served as /v1/...; a later v2 can live next to it.
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });

  // Validate any param declared with a Zod schema:
  // @Body({ schema: createThingSchema }). Params without a schema pass through.
  app.useGlobalPipes(
    new StandardSchemaValidationPipe({
      exceptionFactory: (issues) =>
        new BadRequestException({
          code: 'VALIDATION_ERROR',
          message: 'Request validation failed',
          details: issues.map((issue) => ({
            path: (issue.path ?? [])
              .map((segment) =>
                typeof segment === 'object' ? segment.key : segment,
              )
              .join('.'),
            message: issue.message,
          })),
        }),
    }),
  );

  app.useGlobalFilters(new AllExceptionsFilter());

  // Browsers reach the API through a same-origin /api proxy (the Next.js
  // rewrite, or the admin app's Cloudflare Worker), so CORS is only a
  // fallback. It allows our apps' origins and nothing else.
  app.enableCors({
    origin: appUrls.map((url) => new URL(url).origin),
    credentials: true,
    exposedHeaders: ['X-Request-Id'],
  });

  app.enableShutdownHooks();
}

/** Express accepts a hop count, true/false, or a comma-separated list of names/CIDRs. */
function parseTrustProxy(value: string): boolean | number | string {
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^\d+$/.test(value)) return Number(value);
  return value;
}

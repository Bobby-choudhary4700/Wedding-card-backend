import {
  BadRequestException,
  StandardSchemaValidationPipe,
  VersioningType,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter.js';
import type { Env } from './config/env.schema.js';

/**
 * App-wide HTTP setup. main.ts and the e2e tests both call it, so the tests
 * run against exactly the configuration that ships to production.
 */
export function configureApp(app: NestExpressApplication): void {
  const config = app.get<ConfigService<Env, true>>(ConfigService);

  // So req.ip is the real client behind the Next.js rewrite or a load balancer.
  app.set(
    'trust proxy',
    parseTrustProxy(config.get('TRUST_PROXY', { infer: true })),
  );
  app.use(cookieParser());
  // Editor saves can exceed express's 100 kB default. The service caps content at 200 kB.
  app.useBodyParser('json', { limit: '256kb' });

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

  // The browser normally reaches the API through the Next.js /api rewrite
  // (same origin). CORS only matters for direct calls in local development.
  app.enableCors({
    origin: config.get('FRONTEND_URL', { infer: true }),
    credentials: true,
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

import {
  BadRequestException,
  INestApplication,
  StandardSchemaValidationPipe,
  VersioningType,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter.js';
import type { Env } from './config/env.schema.js';

/**
 * App-wide HTTP setup. main.ts and the e2e tests both call it, so the tests
 * run against exactly the configuration that ships to production.
 */
export function configureApp(app: INestApplication): void {
  const config = app.get<ConfigService<Env, true>>(ConfigService);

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

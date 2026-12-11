import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.schema.js';

/** Path of the website's route handler that expires its cached catalog. */
export const CATALOG_REVALIDATE_PATH = '/internal/catalog-revalidate';

const TIMEOUT_MS = 3_000;

/**
 * Tells the website to drop its cached catalog (Next.js cache tag
 * "templates") after an admin changes a design, so the public pages show the
 * change at once. The admin app is a separate site and can't do it itself.
 *
 * Best effort: it never throws. Without CATALOG_REVALIDATE_SECRET, or when
 * the site can't be reached, the cache still expires on its own within
 * minutes (`cacheLife` in the site's `@/lib/api/catalog`).
 */
@Injectable()
export class CatalogCacheService {
  private readonly logger = new Logger(CatalogCacheService.name);
  private readonly endpoint: string;
  private readonly secret: string | undefined;
  private readonly enabled: boolean;

  constructor(config: ConfigService<Env, true>) {
    this.endpoint = new URL(
      CATALOG_REVALIDATE_PATH,
      config.get('FRONTEND_URL', { infer: true }),
    ).toString();
    this.secret = config.get('CATALOG_REVALIDATE_SECRET', { infer: true });
    // The e2e tests share the development setup but not a running website.
    this.enabled =
      Boolean(this.secret) &&
      config.get('NODE_ENV', { infer: true }) !== 'test';
  }

  async expire(reason: string): Promise<void> {
    if (!this.enabled) return;
    try {
      const res = await fetch(this.endpoint, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.secret}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) {
        this.logger.warn('The website refused to refresh its catalog', {
          status: res.status,
          reason,
        });
      }
    } catch (err) {
      this.logger.warn('Could not ask the website to refresh its catalog', {
        reason,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

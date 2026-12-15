import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { Env } from '../../config/env.schema.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { MediaService } from '../media/media.service.js';
import { CatalogCacheService } from '../templates/catalog-cache.service.js';

export interface MaintenanceReport {
  unconfirmedMedia: number;
  unusedMedia: number;
  expiredSessions: number;
  spentTokens: number;
}

/**
 * Hourly housekeeping, plus a check every minute for discounts that start
 * or end. Every step is idempotent, so it's safe if a run is cut short, or
 * if several API instances run it at the same time.
 * It doesn't run under NODE_ENV=test; tests call the methods directly.
 */
@Injectable()
export class MaintenanceService {
  private readonly logger = new Logger(MaintenanceService.name);
  private readonly scheduled: boolean;
  /** Up to when discount windows have been checked. Starts a little back, to catch ones missed while restarting. */
  private discountsCheckedUntil = new Date(Date.now() - 5 * 60 * 1000);

  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaService,
    private readonly catalogCache: CatalogCacheService,
    config: ConfigService<Env, true>,
  ) {
    this.scheduled = config.get('NODE_ENV', { infer: true }) !== 'test';
  }

  /**
   * When a scheduled discount starts or ends, the website's cached catalog
   * shows the wrong price until it expires. Checkout is always right (it
   * prices with the server's clock); this makes the website catch up within
   * a minute.
   */
  @Cron(CronExpression.EVERY_MINUTE, {
    name: 'discount-windows',
    waitForCompletion: true,
  })
  async onDiscountSchedule(): Promise<void> {
    if (!this.scheduled) return;
    try {
      await this.refreshCatalogIfDiscountsChanged();
    } catch (error) {
      this.logger.warn('Discount check failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Expires the website's catalog if a discount started or ended since the last check. Returns how many did. */
  async refreshCatalogIfDiscountsChanged(now = new Date()): Promise<number> {
    const since = this.discountsCheckedUntil;
    const window = { gt: since, lte: now };
    const changed = await this.prisma.template.count({
      where: {
        isActive: true,
        discountPercent: { not: null },
        OR: [{ discountStartsAt: window }, { discountEndsAt: window }],
      },
    });
    this.discountsCheckedUntil = now;
    if (changed > 0) {
      this.logger.log('A discount started or ended; refreshing the catalog', {
        designs: changed,
      });
      await this.catalogCache.expire('discount.window');
    }
    return changed;
  }

  @Cron(CronExpression.EVERY_HOUR, {
    name: 'maintenance',
    waitForCompletion: true,
  })
  async onSchedule(): Promise<void> {
    if (!this.scheduled) return;
    try {
      const report = await this.run();
      if (Object.values(report).some((n) => n > 0)) {
        this.logger.log('Maintenance finished', { ...report });
      }
    } catch (error) {
      this.logger.error(
        'Maintenance failed',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  async run(now = new Date()): Promise<MaintenanceReport> {
    const media = await this.media.cleanUp({ now });

    const sessions = await this.prisma.session.deleteMany({
      where: { expiresAt: { lt: now } },
    });
    // Used or expired links can never be redeemed again.
    const tokens = await this.prisma.verificationToken.deleteMany({
      where: { OR: [{ expiresAt: { lt: now } }, { usedAt: { not: null } }] },
    });

    return {
      unconfirmedMedia: media.unconfirmed,
      unusedMedia: media.unused,
      expiredSessions: sessions.count,
      spentTokens: tokens.count,
    };
  }
}

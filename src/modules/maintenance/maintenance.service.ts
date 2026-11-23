import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { Env } from '../../config/env.schema.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { MediaService } from '../media/media.service.js';

export interface MaintenanceReport {
  unconfirmedMedia: number;
  unusedMedia: number;
  expiredSessions: number;
  spentTokens: number;
}

/**
 * Hourly housekeeping. Every step is idempotent, so it's safe if a run is
 * cut short, or if several API instances run it at the same time.
 * It doesn't run under NODE_ENV=test; tests call run() directly.
 */
@Injectable()
export class MaintenanceService {
  private readonly logger = new Logger(MaintenanceService.name);
  private readonly scheduled: boolean;

  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaService,
    config: ConfigService<Env, true>,
  ) {
    this.scheduled = config.get('NODE_ENV', { infer: true }) !== 'test';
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

import {
  Controller,
  Get,
  ServiceUnavailableException,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { PrismaService } from '../../prisma/prisma.service.js';
import { Public } from '../auth/decorators/auth.decorators.js';

@Public()
@SkipThrottle()
@Controller({ path: 'health', version: ['1', VERSION_NEUTRAL] })
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  /** Liveness + database reachability. Served at `/v1/health` and `/health`. */
  @Get()
  async check(): Promise<{ status: 'ok'; database: 'up'; uptime: number }> {
    if (!(await this.prisma.ping())) {
      throw new ServiceUnavailableException({
        code: 'DATABASE_UNAVAILABLE',
        message: 'Database is unreachable',
      });
    }
    return {
      status: 'ok',
      database: 'up',
      uptime: Math.round(process.uptime()),
    };
  }
}

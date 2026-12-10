import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { validateEnv } from './config/env.schema.js';
import { AuditModule } from './modules/audit/audit.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { MailModule } from './modules/mail/mail.module.js';
import { UsersModule } from './modules/users/users.module.js';
import { StorageModule } from './modules/storage/storage.module.js';
import { TemplatesModule } from './modules/templates/templates.module.js';
import { InvitationsModule } from './modules/invitations/invitations.module.js';
import { OrdersModule } from './modules/orders/orders.module.js';
import { AdminModule } from './modules/admin/admin.module.js';
import { MaintenanceModule } from './modules/maintenance/maintenance.module.js';
import { MediaModule } from './modules/media/media.module.js';
import { PrismaModule } from './prisma/prisma.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnv,
    }),
    // Default per-IP limit for every route. Sensitive auth routes set
    // stricter limits with @Throttle(). Storage is in-memory, so it's per
    // instance; switch to Redis when running more than one.
    ThrottlerModule.forRoot({
      throttlers: [{ name: 'default', ttl: 60_000, limit: 300 }],
    }),
    // Cron jobs (see MaintenanceModule). They run in every API instance;
    // the jobs are idempotent, so that's safe.
    ScheduleModule.forRoot(),
    PrismaModule,
    MailModule,
    AuditModule,
    UsersModule,
    HealthModule,
    AuthModule,
    StorageModule,
    TemplatesModule,
    InvitationsModule,
    OrdersModule,
    MediaModule,
    MaintenanceModule,
    AdminModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}

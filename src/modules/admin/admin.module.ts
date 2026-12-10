import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { MediaModule } from '../media/media.module.js';
import { OrdersModule } from '../orders/orders.module.js';
import { TemplatesModule } from '../templates/templates.module.js';
import { UsersModule } from '../users/users.module.js';
import { AdminAccountsService } from './admin-accounts.service.js';
import { AdminCatalogService } from './admin-catalog.service.js';
import { AdminInvitationsService } from './admin-invitations.service.js';
import { AdminQueriesService } from './admin-queries.service.js';
import { AdminTemplatesService } from './admin-templates.service.js';
import { AdminController } from './admin.controller.js';

/**
 * The back office: /v1/admin/*, ADMIN role only. Reads are its own queries;
 * money moves only through OrdersService (refunds), never here directly.
 */
@Module({
  imports: [
    AuthModule,
    OrdersModule,
    MediaModule,
    TemplatesModule,
    UsersModule,
  ],
  controllers: [AdminController],
  providers: [
    AdminQueriesService,
    AdminCatalogService,
    AdminAccountsService,
    AdminTemplatesService,
    AdminInvitationsService,
  ],
})
export class AdminModule {}

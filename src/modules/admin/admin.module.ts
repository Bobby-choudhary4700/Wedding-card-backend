import { Module } from '@nestjs/common';
import { MediaModule } from '../media/media.module.js';
import { OrdersModule } from '../orders/orders.module.js';
import { AdminAccountsService } from './admin-accounts.service.js';
import { AdminCatalogService } from './admin-catalog.service.js';
import { AdminQueriesService } from './admin-queries.service.js';
import { AdminController } from './admin.controller.js';

/**
 * The back office: /v1/admin/*, ADMIN role only. Reads are its own queries;
 * money moves only through OrdersService (refunds), never here directly.
 */
@Module({
  imports: [OrdersModule, MediaModule],
  controllers: [AdminController],
  providers: [AdminQueriesService, AdminCatalogService, AdminAccountsService],
})
export class AdminModule {}

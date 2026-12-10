import { Global, Module } from '@nestjs/common';
import { AdminAuditService } from './admin-audit.service.js';

/**
 * The admin activity log. Global, because the changes it records happen in
 * several modules (admin, orders, templates, users).
 */
@Global()
@Module({
  providers: [AdminAuditService],
  exports: [AdminAuditService],
})
export class AuditModule {}

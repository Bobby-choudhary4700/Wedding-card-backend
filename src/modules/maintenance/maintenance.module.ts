import { Module } from '@nestjs/common';
import { MediaModule } from '../media/media.module.js';
import { TemplatesModule } from '../templates/templates.module.js';
import { MaintenanceService } from './maintenance.service.js';

/** Scheduled housekeeping (photo cleanup, expired sessions and tokens, discount windows). */
@Module({
  imports: [MediaModule, TemplatesModule],
  providers: [MaintenanceService],
})
export class MaintenanceModule {}

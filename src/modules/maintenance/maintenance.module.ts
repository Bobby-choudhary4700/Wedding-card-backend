import { Module } from '@nestjs/common';
import { MediaModule } from '../media/media.module.js';
import { MaintenanceService } from './maintenance.service.js';

/** Scheduled housekeeping (photo cleanup, expired sessions and tokens). */
@Module({
  imports: [MediaModule],
  providers: [MaintenanceService],
})
export class MaintenanceModule {}

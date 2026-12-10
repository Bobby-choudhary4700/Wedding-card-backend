import { Module } from '@nestjs/common';
import { MediaModule } from '../media/media.module.js';
import { AccountDeletionService } from './account-deletion.service.js';
import { UsersService } from './users.service.js';

@Module({
  imports: [MediaModule],
  providers: [UsersService, AccountDeletionService],
  exports: [UsersService, AccountDeletionService],
})
export class UsersModule {}

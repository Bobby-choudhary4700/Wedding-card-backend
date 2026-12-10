import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AccountDeletionService } from '../users/account-deletion.service.js';

/**
 * Admin account actions. Deletion itself is the shared
 * AccountDeletionService (customers can also delete their own account).
 */
@Injectable()
export class AdminAccountsService {
  constructor(private readonly deletion: AccountDeletionService) {}

  async deleteAccount(userId: string, adminId: string): Promise<void> {
    if (userId === adminId) {
      throw new BadRequestException({
        code: 'CANNOT_DELETE_SELF',
        message: 'You cannot delete your own account here',
      });
    }
    const found = await this.deletion.deleteAccount(userId, { adminId });
    if (!found) {
      throw new NotFoundException({
        code: 'USER_NOT_FOUND',
        message: 'User not found',
      });
    }
  }
}

import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { MediaService } from '../media/media.service.js';

/**
 * Account deletion, as the Privacy Policy promises (within 30 days of a
 * request). Everything personal goes: invitations, photos, sessions and
 * email links. The user row stays, anonymised, because orders must be kept
 * for tax records and they reference it. The email address is freed, so the
 * person can sign up again later.
 */
@Injectable()
export class AdminAccountsService {
  private readonly logger = new Logger(AdminAccountsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaService,
  ) {}

  async deleteAccount(userId: string, adminId: string): Promise<void> {
    if (userId === adminId) {
      throw new BadRequestException({
        code: 'CANNOT_DELETE_SELF',
        message: 'You cannot delete your own account here',
      });
    }
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException({
        code: 'USER_NOT_FOUND',
        message: 'User not found',
      });
    }
    if (user.deletedAt) return;
    if (user.role === 'ADMIN') {
      throw new ConflictException({
        code: 'CANNOT_DELETE_ADMIN',
        message:
          'Admin accounts cannot be deleted here. Remove the admin role first.',
      });
    }

    const keys = await this.prisma.$transaction(async (tx) => {
      const media = await tx.media.findMany({
        where: { userId },
        select: { key: true },
      });
      await tx.media.deleteMany({ where: { userId } });
      await tx.invitation.deleteMany({ where: { userId } });
      await tx.session.deleteMany({ where: { userId } });
      await tx.verificationToken.deleteMany({ where: { userId } });
      await tx.user.update({
        where: { id: userId },
        data: {
          // .invalid is reserved (RFC 2606), so this can never receive mail.
          email: `deleted-${userId}@deleted.invalid`,
          name: 'Deleted user',
          passwordHash: null,
          googleId: null,
          emailVerified: null,
          deletedAt: new Date(),
        },
      });
      return media.map((m) => m.key);
    });

    await this.media.deleteFiles(keys);
    this.logger.log(`Account ${userId} deleted`, {
      userId,
      adminId,
      photos: keys.length,
    });
  }
}

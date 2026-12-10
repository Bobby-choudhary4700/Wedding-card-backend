import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AdminAuditService } from '../audit/admin-audit.service.js';
import { MediaService } from '../media/media.service.js';

/**
 * Deletes an account, for the customer themselves (`DELETE /users/me`) or an
 * admin (`DELETE /admin/users/:id`). Everything personal goes: invitations,
 * photos, sessions and email links. The user row stays, anonymised, because
 * orders must be kept for tax records and they reference it. The email
 * address is freed, so the person can sign up again later.
 *
 * Callers check who may delete whom; this refuses admin accounts in any case.
 */
@Injectable()
export class AccountDeletionService {
  private readonly logger = new Logger(AccountDeletionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaService,
    private readonly audit: AdminAuditService,
  ) {}

  /** Returns false if the account doesn't exist; deleting twice is a no-op. */
  async deleteAccount(
    userId: string,
    by: { adminId: string } | 'self',
  ): Promise<boolean> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) return false;
    if (user.deletedAt) return true;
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
      const invitationIds = (
        await tx.invitation.findMany({
          where: { userId },
          select: { id: true },
        })
      ).map((i) => i.id);
      await tx.media.deleteMany({ where: { userId } });
      await tx.invitation.deleteMany({ where: { userId } });
      await tx.session.deleteMany({ where: { userId } });
      await tx.verificationToken.deleteMany({ where: { userId } });
      // The activity log keeps who did what and when, against ids that no
      // longer name anyone; suspension reasons and notes about their links
      // are free text about the person, so they go too (Privacy Policy §5).
      await tx.adminAction.updateMany({
        where: {
          OR: [
            { targetType: 'USER', targetId: userId, action: 'user.suspend' },
            // Notes to the owner when a link was disabled.
            { targetType: 'INVITATION', targetId: { in: invitationIds } },
          ],
        },
        data: { details: Prisma.DbNull },
      });
      if (by !== 'self') {
        await this.audit.record(
          {
            adminId: by.adminId,
            action: 'user.delete',
            targetType: 'USER',
            targetId: userId,
          },
          tx,
        );
      }
      await tx.user.update({
        where: { id: userId },
        data: {
          // .invalid is reserved (RFC 2606), so this can never receive mail.
          email: `deleted-${userId}@deleted.invalid`,
          name: 'Deleted user',
          phone: null,
          passwordHash: null,
          googleId: null,
          emailVerified: null,
          suspendedAt: null,
          suspendedReason: null,
          suspendedById: null,
          deletedAt: new Date(),
        },
      });
      return media.map((m) => m.key);
    });

    await this.media.deleteFiles(keys);
    this.logger.log(`Account ${userId} deleted`, {
      userId,
      by: by === 'self' ? 'self' : `admin:${by.adminId}`,
      photos: keys.length,
    });
    return true;
  }
}

import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Role, User } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AdminAuditService } from '../audit/admin-audit.service.js';
import {
  PASSWORD_RESET_TTL_MS,
  EMAIL_VERIFY_TTL_MS,
} from '../auth/auth.constants.js';
import { SessionCheckService } from '../auth/session-check.service.js';
import { VerificationTokensService } from '../auth/verification-tokens.service.js';
import { MailService } from '../mail/mail.service.js';
import { AccountDeletionService } from '../users/account-deletion.service.js';

const notFound = () =>
  new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found' });

/**
 * What an admin can do to a customer's account. Every change writes one
 * AdminAction in the same transaction, and takes effect at once: the auth
 * guard re-checks sessions and roles (SessionCheckService).
 *
 * Admins can't act on their own account here, and can't suspend another
 * admin: remove the admin role first.
 */
@Injectable()
export class AdminAccountsService {
  private readonly logger = new Logger(AdminAccountsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly deletion: AccountDeletionService,
    private readonly audit: AdminAuditService,
    private readonly sessionCheck: SessionCheckService,
    private readonly tokens: VerificationTokensService,
    private readonly mail: MailService,
  ) {}

  async deleteAccount(userId: string, adminId: string): Promise<void> {
    if (userId === adminId) {
      throw new BadRequestException({
        code: 'CANNOT_DELETE_SELF',
        message: 'You cannot delete your own account here',
      });
    }
    const found = await this.deletion.deleteAccount(userId, { adminId });
    if (!found) throw notFound();
    this.sessionCheck.forgetUser(userId);
  }

  /**
   * Signs the customer out everywhere and stops them signing in. Their
   * invitations stay online unless `takeLinksOffline` is set (PLAN.md
   * Phase 10 decisions); then their live links are disabled with reason
   * ACCOUNT_SUSPENDED, and reactivating brings back only those. Suspending
   * an already-suspended account changes nothing.
   */
  async suspend(
    userId: string,
    reason: string,
    adminId: string,
    takeLinksOffline = false,
  ): Promise<void> {
    const user = await this.loadTarget(userId, adminId);
    if (user.role === 'ADMIN') {
      throw new ConflictException({
        code: 'CANNOT_SUSPEND_ADMIN',
        message: 'Admins can’t be suspended. Remove the admin role first.',
      });
    }
    if (user.suspendedAt) return;

    const now = new Date();
    const linksTakenOffline = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.user.updateMany({
        where: { id: userId, suspendedAt: null, deletedAt: null },
        data: {
          suspendedAt: now,
          suspendedReason: reason,
          suspendedById: adminId,
        },
      });
      if (count === 0) return null; // suspended or deleted meanwhile
      await tx.session.deleteMany({ where: { userId } });
      let links = 0;
      if (takeLinksOffline) {
        // Only live links: drafts aren't public, and links an admin already
        // disabled keep their own reason (reactivation won't bring them back).
        ({ count: links } = await tx.invitation.updateMany({
          where: { userId, status: 'PUBLISHED', disabledAt: null },
          data: {
            disabledAt: now,
            disabledReason: 'ACCOUNT_SUSPENDED',
            disabledNote: null,
            disabledById: adminId,
          },
        }));
      }
      await this.audit.record(
        {
          adminId,
          action: 'user.suspend',
          targetType: 'USER',
          targetId: userId,
          details: {
            reason,
            ...(takeLinksOffline && { linksTakenOffline: links }),
          },
        },
        tx,
      );
      return links;
    });
    if (linksTakenOffline === null) return;

    this.sessionCheck.forgetUser(userId);
    this.logger.log('Account suspended', {
      userId,
      adminId,
      linksTakenOffline,
    });
    await this.mail.sendAccountSuspended(
      user.email,
      user.name,
      reason,
      linksTakenOffline,
    );
  }

  async reactivate(userId: string, adminId: string): Promise<void> {
    const user = await this.loadTarget(userId, adminId);
    if (!user.suspendedAt) return;

    const linksRestored = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.user.updateMany({
        where: { id: userId, suspendedAt: { not: null } },
        data: { suspendedAt: null, suspendedReason: null, suspendedById: null },
      });
      if (count === 0) return null;
      // Only the links the suspension took down; ones an admin disabled
      // separately stay offline.
      const { count: links } = await tx.invitation.updateMany({
        where: { userId, disabledReason: 'ACCOUNT_SUSPENDED' },
        data: {
          disabledAt: null,
          disabledReason: null,
          disabledNote: null,
          disabledById: null,
        },
      });
      await this.audit.record(
        {
          adminId,
          action: 'user.reactivate',
          targetType: 'USER',
          targetId: userId,
          ...(links > 0 && { details: { linksRestored: links } }),
        },
        tx,
      );
      return links;
    });
    if (linksRestored === null) return;

    this.sessionCheck.forgetUser(userId);
    this.logger.log('Account reactivated', { userId, adminId, linksRestored });
    await this.mail.sendAccountReactivated(
      user.email,
      user.name,
      linksRestored,
    );
  }

  /** Signs out every device; the customer can sign in again. */
  async signOutEverywhere(
    userId: string,
    adminId: string,
  ): Promise<{ count: number }> {
    await this.loadTarget(userId, adminId);
    const count = await this.prisma.$transaction(async (tx) => {
      const deleted = await tx.session.deleteMany({ where: { userId } });
      await this.audit.record(
        {
          adminId,
          action: 'user.sign_out_everywhere',
          targetType: 'USER',
          targetId: userId,
          details: { sessions: deleted.count },
        },
        tx,
      );
      return deleted.count;
    });
    this.sessionCheck.forgetUser(userId);
    return { count };
  }

  /**
   * Emails the customer a password-reset link, as "Forgot password" would.
   * The admin never sees or sets a password.
   */
  async sendPasswordReset(userId: string, adminId: string): Promise<void> {
    const user = await this.loadTarget(userId, adminId);
    if (user.suspendedAt) {
      throw new ConflictException({
        code: 'ACCOUNT_SUSPENDED',
        message:
          'Reactivate the account first: it can’t sign in while suspended',
      });
    }
    // Logged before sending: if the log write fails, no email goes out (the
    // unused token just expires).
    const token = await this.tokens.issue(
      userId,
      'PASSWORD_RESET',
      PASSWORD_RESET_TTL_MS,
    );
    await this.audit.record({
      adminId,
      action: 'user.password_reset_email',
      targetType: 'USER',
      targetId: userId,
    });
    await this.mail.sendPasswordReset(user.email, user.name, token);
  }

  async resendVerification(userId: string, adminId: string): Promise<void> {
    const user = await this.loadTarget(userId, adminId);
    if (user.emailVerified) {
      throw new ConflictException({
        code: 'ALREADY_VERIFIED',
        message: 'This email address is already confirmed',
      });
    }
    const token = await this.tokens.issue(
      userId,
      'EMAIL_VERIFY',
      EMAIL_VERIFY_TTL_MS,
    );
    await this.audit.record({
      adminId,
      action: 'user.verification_email',
      targetType: 'USER',
      targetId: userId,
    });
    await this.mail.sendVerifyEmail(user.email, user.name, token);
  }

  /**
   * Makes a customer an admin, or removes the role. There must always be at
   * least one active admin left.
   */
  async changeRole(userId: string, role: Role, adminId: string): Promise<void> {
    if (userId === adminId) {
      throw new BadRequestException({
        code: 'CANNOT_CHANGE_OWN_ROLE',
        message: 'Ask another admin to change your role',
      });
    }
    const user = await this.loadTarget(userId, adminId);
    if (user.role === role) return;
    if (role === 'ADMIN' && user.suspendedAt) {
      throw new ConflictException({
        code: 'ACCOUNT_SUSPENDED',
        message: 'Reactivate the account before making it an admin',
      });
    }

    await this.prisma.$transaction(async (tx) => {
      if (role === 'USER') {
        const others = await tx.user.count({
          where: {
            role: 'ADMIN',
            id: { not: userId },
            deletedAt: null,
            suspendedAt: null,
          },
        });
        if (others === 0) {
          throw new ConflictException({
            code: 'LAST_ADMIN',
            message: 'There must always be at least one admin',
          });
        }
      }
      await tx.user.update({ where: { id: userId }, data: { role } });
      await this.audit.record(
        {
          adminId,
          action: 'user.role_change',
          targetType: 'USER',
          targetId: userId,
          details: { from: user.role, to: role },
        },
        tx,
      );
    });
    // The guard reads the role from the database, so this applies at once.
    this.sessionCheck.forgetUser(userId);
    this.logger.log('Role changed', { userId, adminId, role });
  }

  /** The account an action is for: exists, isn't deleted, isn't the caller. */
  private async loadTarget(userId: string, adminId: string): Promise<User> {
    if (userId === adminId) {
      throw new BadRequestException({
        code: 'CANNOT_TARGET_SELF',
        message: 'Use your own Profile and Security pages for your account',
      });
    }
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw notFound();
    if (user.deletedAt) {
      throw new ConflictException({
        code: 'USER_DELETED',
        message: 'This account has been deleted',
      });
    }
    return user;
  }
}

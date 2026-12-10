import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma, type User } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { MailService } from '../mail/mail.service.js';
import { AccountDeletionService } from '../users/account-deletion.service.js';
import {
  normalizeEmail,
  toPublicUser,
  type PublicUser,
} from '../users/users.service.js';
import type {
  ChangeEmailInput,
  ChangePasswordInput,
  DeleteAccountInput,
  UpdateProfileInput,
} from './account.schemas.js';
import { EMAIL_VERIFY_TTL_MS } from './auth.constants.js';
import type { AuthUser } from './auth.types.js';
import { describeDevice, maskIp } from './devices.js';
import { hashPassword, verifyPassword } from './password.js';
import { SessionCheckService } from './session-check.service.js';
import { VerificationTokensService } from './verification-tokens.service.js';

/** One row of "signed-in devices". */
export interface DeviceSession {
  id: string;
  device: string;
  /** Masked, e.g. "203.0.113.•". */
  ip: string | null;
  lastUsedAt: string;
  createdAt: string;
  /** The device making this request. */
  current: boolean;
}

/** `path` is the form field the message belongs to. */
const wrongPassword = (path: string) =>
  new BadRequestException({
    code: 'WRONG_PASSWORD',
    message: 'Your current password is incorrect',
    details: [{ path, message: 'Incorrect password' }],
  });

const emailTaken = () =>
  new ConflictException({
    code: 'EMAIL_TAKEN',
    message: 'An account with this email already exists',
  });

/**
 * The signed-in customer's own account (`/users/me`): profile, email and
 * password changes, signed-in devices and self-service deletion. Every
 * method acts only on the caller's account.
 */
@Injectable()
export class AccountService {
  private readonly logger = new Logger(AccountService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: VerificationTokensService,
    private readonly mail: MailService,
    private readonly deletion: AccountDeletionService,
    private readonly sessionCheck: SessionCheckService,
  ) {}

  async updateProfile(
    userId: string,
    input: UpdateProfileInput,
  ): Promise<PublicUser> {
    await this.load(userId);
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: {
        ...(input.name !== undefined && { name: input.name }),
        ...(input.phone !== undefined && { phone: input.phone }),
      },
    });
    return toPublicUser(user);
  }

  /**
   * Emails a confirmation link to the new address. Nothing changes until
   * it's opened (confirmEmailChange), so a typo can't lock anyone out.
   */
  async requestEmailChange(
    userId: string,
    input: ChangeEmailInput,
  ): Promise<void> {
    const user = await this.load(userId);
    await this.checkPassword(user, input.password);
    const newEmail = normalizeEmail(input.newEmail);
    if (newEmail === user.email) {
      throw new BadRequestException({
        code: 'SAME_EMAIL',
        message: 'This is already your email address',
        details: [{ path: 'newEmail', message: 'This is your current email' }],
      });
    }
    const taken = await this.prisma.user.findUnique({
      where: { email: newEmail },
      select: { id: true },
    });
    if (taken) throw emailTaken();

    const token = await this.tokens.issue(
      user.id,
      'EMAIL_CHANGE',
      EMAIL_VERIFY_TTL_MS,
      newEmail,
    );
    await this.mail.sendEmailChange(newEmail, user.name, token);
  }

  /**
   * Opening the link proves the customer owns the new address, so it's also
   * marked verified. Works signed out (the link may be opened on a phone).
   */
  async confirmEmailChange(token: string): Promise<PublicUser> {
    const change = await this.tokens.consumeEmailChange(token);
    const user = change
      ? await this.prisma.user.findUnique({ where: { id: change.userId } })
      : null;
    if (!change || !user || user.deletedAt) {
      throw new BadRequestException({
        code: 'INVALID_TOKEN',
        message: 'This link is invalid or has expired',
      });
    }
    let updated: User;
    try {
      updated = await this.prisma.user.update({
        where: { id: user.id },
        data: { email: change.newEmail, emailVerified: new Date() },
      });
    } catch (error) {
      // Someone signed up with that address after the link was sent.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw emailTaken();
      }
      throw error;
    }
    // Links sent to the old address no longer make sense.
    await this.prisma.verificationToken.deleteMany({
      where: { userId: user.id, type: 'EMAIL_VERIFY', usedAt: null },
    });
    this.logger.log('Email address changed', { userId: user.id });
    await this.mail.sendEmailChangedNotice(
      user.email,
      user.name,
      change.newEmail,
    );
    return toPublicUser(updated);
  }

  /** Sets a new password and signs out every other device (not this one). */
  async changePassword(
    caller: AuthUser,
    input: ChangePasswordInput,
  ): Promise<PublicUser> {
    const user = await this.load(caller.id);
    // Google-only accounts may set a first password without a current one.
    if (user.passwordHash) {
      await this.checkPassword(user, input.currentPassword, 'currentPassword');
    }
    const updated = await this.prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: await hashPassword(input.newPassword) },
    });
    await this.prisma.session.deleteMany({
      where: { userId: user.id, id: { not: caller.sessionId } },
    });
    this.sessionCheck.forgetUser(user.id);
    this.logger.log('Password changed', { userId: user.id });
    await this.mail.sendPasswordChanged(user.email, user.name);
    return toPublicUser(updated);
  }

  async listSessions(caller: AuthUser): Promise<DeviceSession[]> {
    const rows = await this.prisma.session.findMany({
      where: { userId: caller.id, expiresAt: { gt: new Date() } },
      orderBy: { lastUsedAt: 'desc' },
      take: 50,
    });
    return rows.map((s) => ({
      id: s.id,
      device: describeDevice(s.userAgent),
      ip: maskIp(s.ip),
      lastUsedAt: s.lastUsedAt.toISOString(),
      createdAt: s.createdAt.toISOString(),
      current: s.id === caller.sessionId,
    }));
  }

  /** Signs out one of the caller's other devices. */
  async revokeSession(caller: AuthUser, sessionId: string): Promise<void> {
    if (sessionId === caller.sessionId) {
      throw new BadRequestException({
        code: 'CURRENT_SESSION',
        message: 'To sign out this device, use Sign out',
      });
    }
    const { count } = await this.prisma.session.deleteMany({
      where: { id: sessionId, userId: caller.id },
    });
    this.sessionCheck.forgetSession(sessionId);
    if (count === 0) {
      throw new NotFoundException({
        code: 'SESSION_NOT_FOUND',
        message: 'That device is already signed out',
      });
    }
  }

  async revokeOtherSessions(caller: AuthUser): Promise<{ count: number }> {
    const { count } = await this.prisma.session.deleteMany({
      where: { userId: caller.id, id: { not: caller.sessionId } },
    });
    this.sessionCheck.forgetUser(caller.id);
    return { count };
  }

  /**
   * Deletes the caller's own account (see AccountDeletionService). The
   * customer types their email address, and their password if they have one.
   */
  async deleteSelf(userId: string, input: DeleteAccountInput): Promise<void> {
    const user = await this.load(userId);
    if (normalizeEmail(input.confirmEmail) !== user.email) {
      throw new BadRequestException({
        code: 'CONFIRMATION_MISMATCH',
        message: 'Type your email address exactly to confirm',
        details: [{ path: 'confirmEmail', message: "That's not your email" }],
      });
    }
    await this.checkPassword(user, input.password);
    await this.deletion.deleteAccount(user.id, 'self');
    this.sessionCheck.forgetUser(user.id);
  }

  /** The caller's account; a deleted one counts as signed out. */
  private async load(userId: string): Promise<User> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.deletedAt) {
      throw new UnauthorizedException({
        code: 'UNAUTHENTICATED',
        message: 'Sign in required',
      });
    }
    return user;
  }

  /** Only accounts with a password are asked for it. */
  private async checkPassword(
    user: User,
    password: string | undefined,
    path = 'password',
  ): Promise<void> {
    if (!user.passwordHash) return;
    if (!password || !(await verifyPassword(user.passwordHash, password))) {
      throw wrongPassword(path);
    }
  }
}

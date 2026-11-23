import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Prisma, type User } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { MailService } from '../mail/mail.service.js';
import {
  normalizeEmail,
  toPublicUser,
  type PublicUser,
} from '../users/users.service.js';
import {
  EMAIL_VERIFY_TTL_MS,
  PASSWORD_RESET_TTL_MS,
} from './auth.constants.js';
import type { RegisterInput, LoginInput } from './auth.schemas.js';
import type { AccessTokenPayload, ClientMeta } from './auth.types.js';
import type { GoogleProfile } from './google-oauth.service.js';
import {
  hashPassword,
  verifyAgainstDummy,
  verifyPassword,
} from './password.js';
import { SessionsService } from './sessions.service.js';
import { VerificationTokensService } from './verification-tokens.service.js';

/** The result of any successful sign-in: the user plus the cookie values. */
export interface AuthResult {
  user: PublicUser;
  accessToken: string;
  /** Null after a refresh that lost a concurrent-rotation race (see SessionsService). */
  refreshToken: string | null;
}

const invalidCredentials = () =>
  new UnauthorizedException({
    code: 'INVALID_CREDENTIALS',
    message: 'Incorrect email or password',
  });

const invalidToken = () =>
  new BadRequestException({
    code: 'INVALID_TOKEN',
    message: 'This link is invalid or has expired',
  });

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly sessions: SessionsService,
    private readonly tokens: VerificationTokensService,
    private readonly mail: MailService,
  ) {}

  async register(input: RegisterInput, meta: ClientMeta): Promise<AuthResult> {
    let user: User;
    try {
      user = await this.prisma.user.create({
        data: {
          name: input.name,
          email: normalizeEmail(input.email),
          passwordHash: await hashPassword(input.password),
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException({
          code: 'EMAIL_TAKEN',
          message: 'An account with this email already exists',
        });
      }
      throw error;
    }

    await this.sendVerification(user);
    return this.startSession(user, meta);
  }

  async login(input: LoginInput, meta: ClientMeta): Promise<AuthResult> {
    const user = await this.prisma.user.findUnique({
      where: { email: normalizeEmail(input.email) },
    });
    if (!user?.passwordHash) {
      await verifyAgainstDummy(input.password);
      throw invalidCredentials();
    }
    if (!(await verifyPassword(user.passwordHash, input.password))) {
      throw invalidCredentials();
    }
    return this.startSession(user, meta);
  }

  async refresh(
    refreshToken: string | undefined,
    meta: ClientMeta,
  ): Promise<AuthResult> {
    const rotated = await this.sessions.rotate(refreshToken, meta);
    const user = rotated
      ? await this.prisma.user.findUnique({ where: { id: rotated.userId } })
      : null;
    if (!rotated || !user) {
      throw new UnauthorizedException({
        code: 'INVALID_REFRESH_TOKEN',
        message: 'Please sign in again',
      });
    }
    return {
      user: toPublicUser(user),
      accessToken: await this.signAccessToken(user, rotated.sessionId),
      refreshToken: rotated.refreshToken,
    };
  }

  logout(refreshToken: string | undefined): Promise<void> {
    return this.sessions.revoke(refreshToken);
  }

  async me(userId: string): Promise<PublicUser> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    // A deleted account's access token stays valid for up to 15 minutes; the
    // site treats this 401 as signed out.
    if (!user || user.deletedAt) {
      throw new UnauthorizedException({
        code: 'UNAUTHENTICATED',
        message: 'Sign in required',
      });
    }
    return toPublicUser(user);
  }

  async verifyEmail(token: string): Promise<PublicUser> {
    const userId = await this.tokens.consume(token, 'EMAIL_VERIFY');
    if (!userId) throw invalidToken();
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: { emailVerified: new Date() },
    });
    return toPublicUser(user);
  }

  async resendVerification(userId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (user && !user.emailVerified) await this.sendVerification(user);
  }

  /** Always succeeds, so the response doesn't reveal whether the email is registered. */
  async forgotPassword(email: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { email: normalizeEmail(email) },
    });
    if (!user) return;
    const token = await this.tokens.issue(
      user.id,
      'PASSWORD_RESET',
      PASSWORD_RESET_TTL_MS,
    );
    await this.mail.sendPasswordReset(user.email, user.name, token);
  }

  /** Sets the new password and signs out every device. */
  async resetPassword(token: string, password: string): Promise<void> {
    const userId = await this.tokens.consume(token, 'PASSWORD_RESET');
    if (!userId) throw invalidToken();
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
    });
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        passwordHash: await hashPassword(password),
        // Opening the emailed link proves they own the address.
        emailVerified: user.emailVerified ?? new Date(),
      },
    });
    await this.sessions.revokeAllForUser(userId);
  }

  /**
   * Signs in with a Google profile. Accounts are matched by Google id first,
   * then by email. Linking to an existing email account requires Google to
   * have verified that email.
   */
  async loginWithGoogle(
    profile: GoogleProfile,
    meta: ClientMeta,
  ): Promise<AuthResult> {
    let user = await this.prisma.user.findUnique({
      where: { googleId: profile.googleId },
    });

    if (!user) {
      if (!profile.emailVerified) {
        throw new UnauthorizedException({
          code: 'GOOGLE_EMAIL_UNVERIFIED',
          message: 'Your Google email address is not verified',
        });
      }
      const existing = await this.prisma.user.findUnique({
        where: { email: profile.email },
      });
      user = existing
        ? await this.prisma.user.update({
            where: { id: existing.id },
            data: {
              googleId: profile.googleId,
              emailVerified: existing.emailVerified ?? new Date(),
            },
          })
        : await this.prisma.user.create({
            data: {
              email: profile.email,
              name: profile.name.slice(0, 80),
              googleId: profile.googleId,
              emailVerified: new Date(),
            },
          });
    }

    return this.startSession(user, meta);
  }

  private async startSession(
    user: User,
    meta: ClientMeta,
  ): Promise<AuthResult> {
    const session = await this.sessions.create(user.id, meta);
    return {
      user: toPublicUser(user),
      accessToken: await this.signAccessToken(user, session.sessionId),
      refreshToken: session.refreshToken,
    };
  }

  private signAccessToken(user: User, sessionId: string): Promise<string> {
    const payload: AccessTokenPayload = {
      sub: user.id,
      role: user.role,
      sid: sessionId,
    };
    return this.jwt.signAsync(payload);
  }

  private async sendVerification(user: User): Promise<void> {
    const token = await this.tokens.issue(
      user.id,
      'EMAIL_VERIFY',
      EMAIL_VERIFY_TTL_MS,
    );
    await this.mail.sendVerifyEmail(user.email, user.name, token);
  }
}

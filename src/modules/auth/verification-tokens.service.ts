import { Injectable } from '@nestjs/common';
import { randomToken, sha256 } from '../../common/crypto.js';
import type { VerificationTokenType } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';

/** Single-use, expiring tokens for email links. Only their SHA-256 is stored. */
@Injectable()
export class VerificationTokensService {
  constructor(private readonly prisma: PrismaService) {}

  /** Creates a token and invalidates any earlier unused one of the same type. */
  async issue(
    userId: string,
    type: VerificationTokenType,
    ttlMs: number,
    /** EMAIL_CHANGE only: the address the link confirms. */
    newEmail?: string,
  ): Promise<string> {
    const token = randomToken();
    await this.prisma.$transaction([
      this.prisma.verificationToken.deleteMany({
        where: { userId, type, usedAt: null },
      }),
      this.prisma.verificationToken.create({
        data: {
          userId,
          type,
          tokenHash: sha256(token),
          expiresAt: new Date(Date.now() + ttlMs),
          newEmail: newEmail ?? null,
        },
      }),
    ]);
    return token;
  }

  /** Like consume(), for EMAIL_CHANGE tokens: also returns the new address. */
  async consumeEmailChange(
    token: string,
  ): Promise<{ userId: string; newEmail: string } | null> {
    const userId = await this.consume(token, 'EMAIL_CHANGE');
    if (!userId) return null;
    const row = await this.prisma.verificationToken.findUnique({
      where: { tokenHash: sha256(token) },
      select: { newEmail: true },
    });
    return row?.newEmail ? { userId, newEmail: row.newEmail } : null;
  }

  /**
   * Marks the token as used and returns its user id. Returns null if it's
   * unknown, expired, already used or of another type. The conditional update
   * makes this atomic, so two concurrent uses can't both succeed.
   */
  async consume(
    token: string,
    type: VerificationTokenType,
  ): Promise<string | null> {
    const tokenHash = sha256(token);
    const { count } = await this.prisma.verificationToken.updateMany({
      where: { tokenHash, type, usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date() },
    });
    if (count !== 1) return null;
    const row = await this.prisma.verificationToken.findUnique({
      where: { tokenHash },
      select: { userId: true },
    });
    return row?.userId ?? null;
  }
}

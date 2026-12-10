import { Injectable } from '@nestjs/common';
import type { Role } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';

/** What the guard needs to know about a signed-in request's session. */
export interface LiveSession {
  userId: string;
  /** The role now, not the one in the token (it may have changed since). */
  role: Role;
}

const TTL_MS = 30_000;
const MAX_ENTRIES = 10_000;

/**
 * Checks that an access token's session still exists and its account is
 * neither suspended nor deleted. Without this, a token stayed valid for up to
 * 15 minutes after the account was suspended or deleted, or the device was
 * signed out.
 *
 * One indexed lookup per session, cached for 30 seconds per API instance.
 * Changes made on this instance call forgetUser() so they apply at once;
 * other instances catch up within the 30 seconds.
 */
@Injectable()
export class SessionCheckService {
  private readonly cache = new Map<
    string,
    { at: number; value: LiveSession | null }
  >();

  constructor(private readonly prisma: PrismaService) {}

  async check(sessionId: string, userId: string): Promise<LiveSession | null> {
    const now = Date.now();
    const hit = this.cache.get(sessionId);
    if (hit && now - hit.at < TTL_MS) {
      return hit.value?.userId === userId ? hit.value : null;
    }

    const session = await this.prisma.session.findUnique({
      where: { id: sessionId },
      select: {
        userId: true,
        expiresAt: true,
        user: { select: { role: true, suspendedAt: true, deletedAt: true } },
      },
    });
    const value =
      session &&
      session.expiresAt.getTime() > now &&
      !session.user.suspendedAt &&
      !session.user.deletedAt
        ? { userId: session.userId, role: session.user.role }
        : null;

    if (this.cache.size >= MAX_ENTRIES) this.cache.clear();
    this.cache.set(sessionId, { at: now, value });
    return value?.userId === userId ? value : null;
  }

  /** Call after changing a user's sessions, role or status. */
  forgetUser(userId: string): void {
    for (const [sessionId, entry] of this.cache) {
      if (entry.value?.userId === userId) this.cache.delete(sessionId);
    }
  }

  forgetSession(sessionId: string): void {
    this.cache.delete(sessionId);
  }
}

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomToken, safeEqual, sha256 } from '../../common/crypto.js';
import type { Env } from '../../config/env.schema.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { REFRESH_REUSE_GRACE_MS } from './auth.constants.js';
import type { ClientMeta } from './auth.types.js';
import { SessionCheckService } from './session-check.service.js';

export interface IssuedSession {
  sessionId: string;
  userId: string;
  /** Raw refresh token for the cookie: "<sessionId>.<secret>". Never stored. */
  refreshToken: string;
}

export interface RotatedSession {
  sessionId: string;
  userId: string;
  /**
   * The new refresh token, or null when this request lost a race with a
   * concurrent refresh. Then the browser already holds (or is receiving) the
   * new token from the request that won, so only a new access token is issued
   * and the refresh cookie is left alone.
   */
  refreshToken: string | null;
}

/**
 * Refresh-token sessions. Each sign-in creates a row. Every refresh rotates
 * the secret, and presenting an outdated secret (outside a short grace window)
 * is treated as token theft: the session is revoked.
 *
 * Several requests can refresh at the same moment, for example parallel page
 * loads right after the access cookie expired. Exactly one of them rotates
 * (a conditional update). The others, presenting the now-previous secret
 * within the grace window, get an access token without another rotation, so
 * no valid cookie is ever orphaned.
 */
@Injectable()
export class SessionsService {
  private readonly logger = new Logger(SessionsService.name);
  private readonly ttlMs: number;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService<Env, true>,
    private readonly sessionCheck: SessionCheckService,
  ) {
    this.ttlMs =
      config.get('REFRESH_TTL_DAYS', { infer: true }) * 24 * 60 * 60 * 1000;
  }

  get refreshTtlMs(): number {
    return this.ttlMs;
  }

  async create(userId: string, meta: ClientMeta): Promise<IssuedSession> {
    const secret = randomToken();
    const session = await this.prisma.session.create({
      data: {
        userId,
        refreshTokenHash: sha256(secret),
        expiresAt: new Date(Date.now() + this.ttlMs),
        ip: meta.ip,
        userAgent: meta.userAgent,
      },
    });
    return {
      sessionId: session.id,
      userId,
      refreshToken: `${session.id}.${secret}`,
    };
  }

  /** Returns null if the presented token is invalid (see RotatedSession for the rest). */
  async rotate(
    rawToken: string | undefined,
    meta: ClientMeta,
  ): Promise<RotatedSession | null> {
    const parsed = parseRefreshToken(rawToken);
    if (!parsed) return null;

    const session = await this.prisma.session.findUnique({
      where: { id: parsed.sessionId },
    });
    if (!session) return null;

    const now = Date.now();
    if (session.expiresAt.getTime() <= now) {
      await this.prisma.session.deleteMany({ where: { id: session.id } });
      return null;
    }

    const presented = sha256(parsed.secret);
    const isCurrent = safeEqual(presented, session.refreshTokenHash);
    const isRecentPrevious =
      session.previousTokenHash !== null &&
      session.rotatedAt !== null &&
      now - session.rotatedAt.getTime() <= REFRESH_REUSE_GRACE_MS &&
      safeEqual(presented, session.previousTokenHash);

    if (!isCurrent && !isRecentPrevious) {
      this.logger.warn(
        `Refresh token reuse detected for session ${session.id}; revoking it`,
      );
      await this.prisma.session.deleteMany({ where: { id: session.id } });
      this.sessionCheck.forgetSession(session.id);
      return null;
    }

    const ids = { sessionId: session.id, userId: session.userId };

    // A concurrent request already rotated away from this secret.
    if (isRecentPrevious) return { ...ids, refreshToken: null };

    const secret = randomToken();
    const { count } = await this.prisma.session.updateMany({
      // Only rotate if nobody else has rotated since we read the row.
      where: { id: session.id, refreshTokenHash: session.refreshTokenHash },
      data: {
        previousTokenHash: session.refreshTokenHash,
        refreshTokenHash: sha256(secret),
        rotatedAt: new Date(now),
        lastUsedAt: new Date(now),
        expiresAt: new Date(now + this.ttlMs),
        ip: meta.ip,
        userAgent: meta.userAgent,
      },
    });
    if (count === 0) return { ...ids, refreshToken: null }; // lost the race

    return { ...ids, refreshToken: `${session.id}.${secret}` };
  }

  /** Signs out the device that owns this refresh token. Invalid tokens are ignored. */
  async revoke(rawToken: string | undefined): Promise<void> {
    const parsed = parseRefreshToken(rawToken);
    if (!parsed) return;
    const session = await this.prisma.session.findUnique({
      where: { id: parsed.sessionId },
    });
    // Only the holder of the secret may sign the session out.
    if (session && safeEqual(sha256(parsed.secret), session.refreshTokenHash)) {
      await this.prisma.session.deleteMany({ where: { id: session.id } });
      this.sessionCheck.forgetSession(session.id);
    }
  }

  async revokeAllForUser(userId: string): Promise<void> {
    await this.prisma.session.deleteMany({ where: { userId } });
    this.sessionCheck.forgetUser(userId);
  }
}

export function parseRefreshToken(
  raw: string | undefined,
): { sessionId: string; secret: string } | null {
  if (!raw || raw.length > 200) return null;
  const dot = raw.indexOf('.');
  if (dot <= 0 || dot === raw.length - 1) return null;
  const sessionId = raw.slice(0, dot);
  const secret = raw.slice(dot + 1);
  if (!/^[a-z0-9]+$/i.test(sessionId) || !/^[\w-]+$/.test(secret)) return null;
  return { sessionId, secret };
}

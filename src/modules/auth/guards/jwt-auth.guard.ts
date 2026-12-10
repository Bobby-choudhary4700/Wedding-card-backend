import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { ACCESS_COOKIE, IS_PUBLIC_KEY } from '../auth.constants.js';
import type { AccessTokenPayload } from '../auth.types.js';
import { SessionCheckService } from '../session-check.service.js';

/**
 * Global guard: every route requires a valid access token unless it's marked
 * `@Public()`. The token comes from the httpOnly `access_token` cookie, or an
 * `Authorization: Bearer` header for non-browser clients.
 *
 * The token alone isn't enough: its session must still exist and the account
 * must not be suspended or deleted (SessionCheckService, cached for 30 s).
 * The role comes from the database too, so a role change applies within 30 s.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly sessions: SessionCheckService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<Request>();
    const token = extractToken(req);
    if (!token) {
      throw new UnauthorizedException({
        code: 'UNAUTHENTICATED',
        message: 'Sign in required',
      });
    }

    let payload: AccessTokenPayload;
    try {
      payload = await this.jwt.verifyAsync<AccessTokenPayload>(token, {
        algorithms: ['HS256'],
      });
    } catch (error) {
      const expired =
        error instanceof Error && error.name === 'TokenExpiredError';
      // TOKEN_EXPIRED tells the frontend to call /auth/refresh and retry.
      throw new UnauthorizedException({
        code: expired ? 'TOKEN_EXPIRED' : 'UNAUTHENTICATED',
        message: expired ? 'Session expired' : 'Sign in required',
      });
    }

    const live = await this.sessions.check(payload.sid, payload.sub);
    if (!live) {
      // Signed out, suspended or deleted. Not TOKEN_EXPIRED: refreshing
      // wouldn't help, and the frontend treats this as signed out.
      throw new UnauthorizedException({
        code: 'UNAUTHENTICATED',
        message: 'Sign in required',
      });
    }
    req.user = { id: payload.sub, role: live.role, sessionId: payload.sid };
    return true;
  }
}

function extractToken(req: Request): string | undefined {
  const cookies = req.cookies as Record<string, string | undefined> | undefined;
  const fromCookie = cookies?.[ACCESS_COOKIE];
  if (fromCookie) return fromCookie;
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) return header.slice(7).trim() || undefined;
  return undefined;
}

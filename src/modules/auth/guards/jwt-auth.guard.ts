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

/**
 * Global guard: every route requires a valid access token unless it's marked
 * `@Public()`. The token comes from the httpOnly `access_token` cookie, or an
 * `Authorization: Bearer` header for non-browser clients.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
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

    try {
      const payload = await this.jwt.verifyAsync<AccessTokenPayload>(token, {
        algorithms: ['HS256'],
      });
      req.user = {
        id: payload.sub,
        role: payload.role,
        sessionId: payload.sid,
      };
      return true;
    } catch (error) {
      const expired =
        error instanceof Error && error.name === 'TokenExpiredError';
      // TOKEN_EXPIRED tells the frontend to call /auth/refresh and retry.
      throw new UnauthorizedException({
        code: expired ? 'TOKEN_EXPIRED' : 'UNAUTHENTICATED',
        message: expired ? 'Session expired' : 'Sign in required',
      });
    }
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

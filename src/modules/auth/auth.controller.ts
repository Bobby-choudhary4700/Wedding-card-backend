import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { safeNextPath } from '../../common/safe-next-path.js';
import type { Env } from '../../config/env.schema.js';
import type { PublicUser } from '../users/users.service.js';
import { AuthCookiesService } from './auth-cookies.service.js';
import {
  AUTH_ROUTE_LIMIT,
  GOOGLE_OAUTH_COOKIE,
  REFRESH_COOKIE,
} from './auth.constants.js';
import {
  forgotPasswordSchema,
  googleCallbackQuerySchema,
  googleStartQuerySchema,
  googleStateCookieSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
  verifyEmailSchema,
  type LoginInput,
  type RegisterInput,
} from './auth.schemas.js';
import { AuthService, type AuthResult } from './auth.service.js';
import type { AuthUser, ClientMeta } from './auth.types.js';
import { CurrentUser, Public } from './decorators/auth.decorators.js';
import { GoogleOAuthService } from './google-oauth.service.js';
import { z } from 'zod';

@Controller('auth')
export class AuthController {
  private readonly logger = new Logger(AuthController.name);
  private readonly frontendUrl: string;

  constructor(
    private readonly auth: AuthService,
    private readonly cookies: AuthCookiesService,
    private readonly google: GoogleOAuthService,
    config: ConfigService<Env, true>,
  ) {
    this.frontendUrl = config.get('FRONTEND_URL', { infer: true });
  }

  @Public()
  @Throttle({ default: AUTH_ROUTE_LIMIT })
  @Post('register')
  async register(
    @Body({ schema: registerSchema }) body: RegisterInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ user: PublicUser }> {
    return this.withSession(res, await this.auth.register(body, meta(req)));
  }

  @Public()
  @Throttle({ default: AUTH_ROUTE_LIMIT })
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Body({ schema: loginSchema }) body: LoginInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ user: PublicUser }> {
    return this.withSession(res, await this.auth.login(body, meta(req)));
  }

  /** Public: it authenticates with the refresh cookie, not the access token. */
  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ user: PublicUser }> {
    try {
      return this.withSession(
        res,
        await this.auth.refresh(refreshCookie(req), meta(req)),
      );
    } catch (error) {
      this.cookies.clearSession(res);
      throw error;
    }
  }

  /** Public, so signing out still works after the access token has expired. */
  @Public()
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.auth.logout(refreshCookie(req));
    this.cookies.clearSession(res);
  }

  @Get('me')
  async me(@CurrentUser() user: AuthUser): Promise<{ user: PublicUser }> {
    return { user: await this.auth.me(user.id) };
  }

  @Public()
  @Throttle({ default: AUTH_ROUTE_LIMIT })
  @Post('verify-email')
  @HttpCode(HttpStatus.OK)
  async verifyEmail(
    @Body({ schema: verifyEmailSchema }) body: { token: string },
  ): Promise<{ user: PublicUser }> {
    return { user: await this.auth.verifyEmail(body.token) };
  }

  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @Post('resend-verification')
  @HttpCode(HttpStatus.NO_CONTENT)
  resendVerification(@CurrentUser() user: AuthUser): Promise<void> {
    return this.auth.resendVerification(user.id);
  }

  @Public()
  @Throttle({ default: AUTH_ROUTE_LIMIT })
  @Post('forgot-password')
  @HttpCode(HttpStatus.NO_CONTENT)
  forgotPassword(
    @Body({ schema: forgotPasswordSchema }) body: { email: string },
  ): Promise<void> {
    return this.auth.forgotPassword(body.email);
  }

  @Public()
  @Throttle({ default: AUTH_ROUTE_LIMIT })
  @Post('reset-password')
  @HttpCode(HttpStatus.NO_CONTENT)
  async resetPassword(
    @Body({ schema: resetPasswordSchema })
    body: { token: string; password: string },
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.auth.resetPassword(body.token, body.password);
    this.cookies.clearSession(res);
  }

  // ── Google sign-in (browser redirects, not JSON) ───────────────────────

  @Public()
  @Throttle({ default: AUTH_ROUTE_LIMIT })
  @Get('google')
  googleStart(
    @Query({ schema: googleStartQuerySchema })
    query: z.infer<typeof googleStartQuerySchema>,
    @Res() res: Response,
  ): void {
    const next = safeNextPath(query.next);
    if (!this.google.isEnabled) {
      return this.redirectToLogin(res, 'google_unavailable', next);
    }
    const request = this.google.createAuthRequest();
    this.cookies.setGoogleState(res, {
      state: request.state,
      codeVerifier: request.codeVerifier,
      next,
    });
    res.redirect(HttpStatus.FOUND, request.url);
  }

  @Public()
  @Throttle({ default: AUTH_ROUTE_LIMIT })
  @Get('google/callback')
  async googleCallback(
    @Query({ schema: googleCallbackQuerySchema })
    query: z.infer<typeof googleCallbackQuerySchema>,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const saved = readGoogleStateCookie(req);
    this.cookies.clearGoogleState(res);
    const next = saved?.next ?? safeNextPath(undefined);

    if (
      !saved ||
      query.error ||
      !query.code ||
      !query.state ||
      query.state !== saved.state
    ) {
      return this.redirectToLogin(
        res,
        query.error === 'access_denied' ? 'google_cancelled' : 'google_failed',
        next,
      );
    }

    try {
      const profile = await this.google.exchangeCode(
        query.code,
        saved.codeVerifier,
      );
      const result = await this.auth.loginWithGoogle(profile, meta(req));
      this.cookies.setSession(res, result.accessToken, result.refreshToken);
      res.redirect(HttpStatus.FOUND, `${this.frontendUrl}${next}`);
    } catch (error) {
      if (isSuspended(error)) {
        return this.redirectToLogin(res, 'account_suspended', next);
      }
      this.logger.warn(
        `Google sign-in failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      this.redirectToLogin(res, 'google_failed', next);
    }
  }

  private withSession(res: Response, result: AuthResult): { user: PublicUser } {
    this.cookies.setSession(res, result.accessToken, result.refreshToken);
    return { user: result.user };
  }

  private redirectToLogin(res: Response, error: string, next: string): void {
    const params = new URLSearchParams({ error, next });
    res.redirect(HttpStatus.FOUND, `${this.frontendUrl}/login?${params}`);
  }
}

function isSuspended(error: unknown): boolean {
  if (!(error instanceof ForbiddenException)) return false;
  const body = error.getResponse();
  return (
    typeof body === 'object' &&
    body !== null &&
    (body as { code?: unknown }).code === 'ACCOUNT_SUSPENDED'
  );
}

function meta(req: Request): ClientMeta {
  return { ip: req.ip, userAgent: req.get('user-agent')?.slice(0, 255) };
}

function refreshCookie(req: Request): string | undefined {
  const cookies = req.cookies as Record<string, string | undefined>;
  return cookies[REFRESH_COOKIE];
}

function readGoogleStateCookie(
  req: Request,
): z.infer<typeof googleStateCookieSchema> | null {
  const raw = (req.cookies as Record<string, string | undefined>)[
    GOOGLE_OAUTH_COOKIE
  ];
  if (!raw) return null;
  try {
    const parsed = googleStateCookieSchema.parse(JSON.parse(raw));
    return { ...parsed, next: safeNextPath(parsed.next) };
  } catch {
    return null;
  }
}

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { CookieOptions, Response } from 'express';
import type { Env } from '../../config/env.schema.js';
import {
  ACCESS_COOKIE,
  GOOGLE_OAUTH_COOKIE,
  GOOGLE_STATE_TTL_MS,
  REFRESH_COOKIE,
} from './auth.constants.js';

/**
 * Sets and clears the auth cookies. They are httpOnly (no JavaScript access),
 * SameSite=Lax (not sent on cross-site POSTs, which blocks CSRF), and Secure
 * in production. Cookies set here pass through the Next.js /api rewrite, so
 * they belong to the website's origin.
 */
@Injectable()
export class AuthCookiesService {
  private readonly base: CookieOptions;
  private readonly accessMaxAgeMs: number;
  private readonly refreshMaxAgeMs: number;

  constructor(config: ConfigService<Env, true>) {
    this.base = {
      httpOnly: true,
      secure: config.get('COOKIE_SECURE', { infer: true }),
      sameSite: 'lax',
      path: '/',
    };
    this.accessMaxAgeMs =
      config.get('JWT_ACCESS_TTL_SECONDS', { infer: true }) * 1000;
    this.refreshMaxAgeMs =
      config.get('REFRESH_TTL_DAYS', { infer: true }) * 24 * 60 * 60 * 1000;
  }

  /** `refreshToken: null` means "keep the browser's current refresh cookie". */
  setSession(
    res: Response,
    accessToken: string,
    refreshToken: string | null,
  ): void {
    // The access cookie expires together with its JWT. When it's gone, the
    // frontend proxy uses the refresh cookie to get a new pair.
    res.cookie(ACCESS_COOKIE, accessToken, {
      ...this.base,
      maxAge: this.accessMaxAgeMs,
    });
    if (refreshToken !== null) {
      res.cookie(REFRESH_COOKIE, refreshToken, {
        ...this.base,
        maxAge: this.refreshMaxAgeMs,
      });
    }
  }

  clearSession(res: Response): void {
    res.clearCookie(ACCESS_COOKIE, this.base);
    res.clearCookie(REFRESH_COOKIE, this.base);
  }

  setGoogleState(
    res: Response,
    value: { state: string; codeVerifier: string; next: string },
  ): void {
    res.cookie(GOOGLE_OAUTH_COOKIE, JSON.stringify(value), {
      ...this.base,
      maxAge: GOOGLE_STATE_TTL_MS,
    });
  }

  clearGoogleState(res: Response): void {
    res.clearCookie(GOOGLE_OAUTH_COOKIE, this.base);
  }
}

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { randomToken } from '../../common/crypto.js';
import type { Env } from '../../config/env.schema.js';

const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];

const tokenResponseSchema = z.object({ id_token: z.string() });

const idTokenClaimsSchema = z.object({
  iss: z.string(),
  aud: z.string(),
  exp: z.number(),
  sub: z.string().min(1),
  email: z.email(),
  email_verified: z.boolean(),
  name: z.string().optional(),
});

export interface GoogleProfile {
  googleId: string;
  email: string;
  emailVerified: boolean;
  name: string;
}

export interface GoogleAuthRequest {
  url: string;
  state: string;
  codeVerifier: string;
}

/**
 * Google sign-in with the OAuth 2.0 authorization-code flow, plus PKCE and a
 * `state` check. The ID token comes straight from Google's token endpoint
 * over TLS in exchange for our client secret. OpenID Connect allows trusting
 * it without verifying its signature in that case; iss, aud and exp are still checked.
 */
@Injectable()
export class GoogleOAuthService {
  private readonly logger = new Logger(GoogleOAuthService.name);
  private readonly clientId?: string;
  private readonly clientSecret?: string;
  /** Goes through the Next.js /api rewrite, so cookies land on the site's origin. */
  readonly redirectUri: string;

  constructor(config: ConfigService<Env, true>) {
    this.clientId = config.get('GOOGLE_CLIENT_ID', { infer: true });
    this.clientSecret = config.get('GOOGLE_CLIENT_SECRET', { infer: true });
    this.redirectUri = `${config.get('FRONTEND_URL', { infer: true })}/api/v1/auth/google/callback`;
  }

  get isEnabled(): boolean {
    return Boolean(this.clientId && this.clientSecret);
  }

  createAuthRequest(): GoogleAuthRequest {
    const state = randomToken(24);
    const codeVerifier = randomToken(48);
    const codeChallenge = createHash('sha256')
      .update(codeVerifier)
      .digest('base64url');
    const params = new URLSearchParams({
      client_id: this.clientId ?? '',
      redirect_uri: this.redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });
    return { url: `${AUTH_ENDPOINT}?${params}`, state, codeVerifier };
  }

  /** Exchanges the callback `code` for the user's verified Google profile. */
  async exchangeCode(
    code: string,
    codeVerifier: string,
  ): Promise<GoogleProfile> {
    const res = await fetch(TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        code_verifier: codeVerifier,
        client_id: this.clientId ?? '',
        client_secret: this.clientSecret ?? '',
        redirect_uri: this.redirectUri,
        grant_type: 'authorization_code',
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      this.logger.warn(`Google token exchange failed with HTTP ${res.status}`);
      throw new Error('Google token exchange failed');
    }
    const { id_token } = tokenResponseSchema.parse(await res.json());
    const claims = idTokenClaimsSchema.parse(decodeJwtPayload(id_token));

    if (!GOOGLE_ISSUERS.includes(claims.iss)) throw new Error('Bad issuer');
    if (claims.aud !== this.clientId) throw new Error('Bad audience');
    if (claims.exp * 1000 < Date.now()) throw new Error('ID token expired');

    return {
      googleId: claims.sub,
      email: claims.email.toLowerCase(),
      emailVerified: claims.email_verified,
      name: claims.name?.trim() || claims.email.split('@')[0],
    };
  }
}

function decodeJwtPayload(jwt: string): unknown {
  const payload = jwt.split('.')[1];
  if (!payload) throw new Error('Malformed ID token');
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
}

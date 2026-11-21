import type { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.schema.js';
import { GoogleOAuthService } from './google-oauth.service.js';

const CLIENT_ID = 'client-123.apps.googleusercontent.com';

function service(clientId: string | null = CLIENT_ID) {
  const values: Record<string, unknown> = {
    GOOGLE_CLIENT_ID: clientId ?? undefined,
    GOOGLE_CLIENT_SECRET: clientId ? 'secret' : undefined,
    FRONTEND_URL: 'http://localhost:3000',
  };
  return new GoogleOAuthService({
    get: (key: string) => values[key],
  } as unknown as ConfigService<Env, true>);
}

function idToken(claims: Record<string, unknown>): string {
  const b64 = (v: unknown) =>
    Buffer.from(JSON.stringify(v)).toString('base64url');
  return `${b64({ alg: 'RS256' })}.${b64(claims)}.sig`;
}

const goodClaims = () => ({
  iss: 'https://accounts.google.com',
  aud: CLIENT_ID,
  exp: Math.floor(Date.now() / 1000) + 600,
  sub: 'google-sub-1',
  email: 'Priya@Example.com',
  email_verified: true,
  name: 'Priya Sharma',
});

function mockTokenResponse(claims: Record<string, unknown>) {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(JSON.stringify({ id_token: idToken(claims) }), {
      status: 200,
    }),
  );
}

afterEach(() => vi.restoreAllMocks());

describe('GoogleOAuthService', () => {
  it('is disabled without credentials', () => {
    expect(service(null).isEnabled).toBe(false);
  });

  it('builds an auth URL with PKCE and state', () => {
    const req = service().createAuthRequest();
    const url = new URL(req.url);
    expect(url.searchParams.get('client_id')).toBe(CLIENT_ID);
    expect(url.searchParams.get('redirect_uri')).toBe(
      'http://localhost:3000/api/v1/auth/google/callback',
    );
    expect(url.searchParams.get('state')).toBe(req.state);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).not.toBe(req.codeVerifier);
  });

  it('returns a normalised profile for a valid ID token', async () => {
    mockTokenResponse(goodClaims());
    await expect(service().exchangeCode('code', 'verifier')).resolves.toEqual({
      googleId: 'google-sub-1',
      email: 'priya@example.com',
      emailVerified: true,
      name: 'Priya Sharma',
    });
  });

  it.each([
    ['a token for another app', { aud: 'someone-else' }, /audience/],
    ['a foreign issuer', { iss: 'https://evil.example' }, /issuer/],
    ['an expired token', { exp: 1000 }, /expired/],
  ])('rejects %s', async (_label, override, error) => {
    mockTokenResponse({ ...goodClaims(), ...override });
    await expect(service().exchangeCode('code', 'verifier')).rejects.toThrow(
      error,
    );
  });

  it('fails when Google rejects the code', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('{}', { status: 400 }),
    );
    await expect(service().exchangeCode('bad', 'verifier')).rejects.toThrow(
      /token exchange failed/,
    );
  });
});

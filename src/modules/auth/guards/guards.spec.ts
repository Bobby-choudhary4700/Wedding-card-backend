import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { IS_PUBLIC_KEY, ROLES_KEY } from '../auth.constants.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { RolesGuard } from './roles.guard.js';

const SECRET = 'unit-test-secret-unit-test-secret-1234';

function context(
  req: Record<string, unknown>,
  metadata: Record<string, unknown> = {},
): { ctx: ExecutionContext; reflector: Reflector } {
  const handler = () => undefined;
  for (const [key, value] of Object.entries(metadata)) {
    Reflect.defineMetadata(key, value, handler);
  }
  const ctx = {
    getHandler: () => handler,
    getClass: () => class {},
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
  return { ctx, reflector: new Reflector() };
}

describe('JwtAuthGuard', () => {
  const jwt = new JwtService({ secret: SECRET });

  it('lets @Public routes through without a token', async () => {
    const { ctx, reflector } = context(
      { headers: {} },
      { [IS_PUBLIC_KEY]: true },
    );
    await expect(
      new JwtAuthGuard(reflector, jwt).canActivate(ctx),
    ).resolves.toBe(true);
  });

  it('rejects a request without a token', async () => {
    const { ctx, reflector } = context({ headers: {}, cookies: {} });
    await expect(
      new JwtAuthGuard(reflector, jwt).canActivate(ctx),
    ).rejects.toMatchObject({
      response: { code: 'UNAUTHENTICATED' },
    });
  });

  it('attaches the user from a valid cookie token', async () => {
    const token = await jwt.signAsync({ sub: 'u1', role: 'USER', sid: 's1' });
    const req: Record<string, unknown> = {
      headers: {},
      cookies: { access_token: token },
    };
    const { ctx, reflector } = context(req);
    await expect(
      new JwtAuthGuard(reflector, jwt).canActivate(ctx),
    ).resolves.toBe(true);
    expect(req.user).toEqual({ id: 'u1', role: 'USER', sessionId: 's1' });
  });

  it('reports TOKEN_EXPIRED for an expired token', async () => {
    const token = await jwt.signAsync(
      { sub: 'u1', role: 'USER', sid: 's1' },
      { expiresIn: -10 },
    );
    const { ctx, reflector } = context({
      headers: {},
      cookies: { access_token: token },
    });
    await expect(
      new JwtAuthGuard(reflector, jwt).canActivate(ctx),
    ).rejects.toMatchObject({
      response: { code: 'TOKEN_EXPIRED' },
    });
  });

  it('rejects a token signed with another secret', async () => {
    const forged = await new JwtService({ secret: 'x'.repeat(40) }).signAsync({
      sub: 'u1',
      role: 'ADMIN',
      sid: 's1',
    });
    const { ctx, reflector } = context({
      headers: { authorization: `Bearer ${forged}` },
      cookies: {},
    });
    await expect(
      new JwtAuthGuard(reflector, jwt).canActivate(ctx),
    ).rejects.toMatchObject({
      response: { code: 'UNAUTHENTICATED' },
    });
  });
});

describe('RolesGuard', () => {
  it('allows routes without @Roles', () => {
    const { ctx, reflector } = context({});
    expect(new RolesGuard(reflector).canActivate(ctx)).toBe(true);
  });

  it('allows a matching role', () => {
    const { ctx, reflector } = context(
      { user: { id: 'u', role: 'ADMIN', sessionId: 's' } },
      { [ROLES_KEY]: ['ADMIN'] },
    );
    expect(new RolesGuard(reflector).canActivate(ctx)).toBe(true);
  });

  it('forbids other roles', () => {
    const { ctx, reflector } = context(
      { user: { id: 'u', role: 'USER', sessionId: 's' } },
      { [ROLES_KEY]: ['ADMIN'] },
    );
    expect(() => new RolesGuard(reflector).canActivate(ctx)).toThrow(
      ForbiddenException,
    );
  });
});

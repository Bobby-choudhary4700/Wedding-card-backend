import type { ConfigService } from '@nestjs/config';
import { sha256 } from '../../common/crypto.js';
import type { Env } from '../../config/env.schema.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { SessionCheckService } from './session-check.service.js';
import { parseRefreshToken, SessionsService } from './sessions.service.js';

type SessionRow = {
  id: string;
  userId: string;
  refreshTokenHash: string;
  previousTokenHash: string | null;
  rotatedAt: Date | null;
  expiresAt: Date;
};

function setup(row: SessionRow | null, rotated = 1) {
  const prisma = {
    session: {
      findUnique: vi.fn().mockResolvedValue(row),
      updateMany: vi.fn().mockResolvedValue({ count: rotated }),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      create: vi.fn(),
    },
  };
  const config = { get: () => 30 } as unknown as ConfigService<Env, true>;
  const sessionCheck = {
    forgetSession: () => undefined,
    forgetUser: () => undefined,
  } as unknown as SessionCheckService;
  const service = new SessionsService(
    prisma as unknown as PrismaService,
    config,
    sessionCheck,
  );
  return { service, prisma };
}

const future = () => new Date(Date.now() + 60_000);

describe('parseRefreshToken', () => {
  it.each([undefined, '', 'nodot', '.secret', 'id.', 'id.with space', 'i d.s'])(
    'rejects %j',
    (raw) => expect(parseRefreshToken(raw)).toBeNull(),
  );

  it('splits a valid token', () => {
    expect(parseRefreshToken('abc123.s3cr3t-_x')).toEqual({
      sessionId: 'abc123',
      secret: 's3cr3t-_x',
    });
  });
});

describe('SessionsService.rotate', () => {
  it('rotates when the current secret is presented', async () => {
    const { service, prisma } = setup({
      id: 's1',
      userId: 'u1',
      refreshTokenHash: sha256('current'),
      previousTokenHash: null,
      rotatedAt: null,
      expiresAt: future(),
    });
    const result = await service.rotate('s1.current', {});
    expect(result?.userId).toBe('u1');
    expect(result?.refreshToken).toMatch(/^s1\./);
    expect(result?.refreshToken).not.toBe('s1.current');
    const { where, data } = prisma.session.updateMany.mock.calls[0][0];
    // Conditional on the row not having been rotated by someone else meanwhile.
    expect(where).toEqual({ id: 's1', refreshTokenHash: sha256('current') });
    expect(data.previousTokenHash).toBe(sha256('current'));
    expect(data.refreshTokenHash).not.toBe(sha256('current'));
  });

  it('returns an access-only result when a concurrent refresh won the race', async () => {
    const { service } = setup(
      {
        id: 's1',
        userId: 'u1',
        refreshTokenHash: sha256('current'),
        previousTokenHash: null,
        rotatedAt: null,
        expiresAt: future(),
      },
      0, // the conditional update matched no row
    );
    expect(await service.rotate('s1.current', {})).toEqual({
      sessionId: 's1',
      userId: 'u1',
      refreshToken: null,
    });
  });

  it('accepts the previous secret within the grace window without rotating again', async () => {
    const { service, prisma } = setup({
      id: 's1',
      userId: 'u1',
      refreshTokenHash: sha256('new'),
      previousTokenHash: sha256('old'),
      rotatedAt: new Date(Date.now() - 5_000),
      expiresAt: future(),
    });
    expect(await service.rotate('s1.old', {})).toEqual({
      sessionId: 's1',
      userId: 'u1',
      refreshToken: null,
    });
    expect(prisma.session.updateMany).not.toHaveBeenCalled();
  });

  it('revokes the session when an old secret is reused after the grace window', async () => {
    const { service, prisma } = setup({
      id: 's1',
      userId: 'u1',
      refreshTokenHash: sha256('new'),
      previousTokenHash: sha256('old'),
      rotatedAt: new Date(Date.now() - 120_000),
      expiresAt: future(),
    });
    expect(await service.rotate('s1.old', {})).toBeNull();
    expect(prisma.session.deleteMany).toHaveBeenCalledWith({
      where: { id: 's1' },
    });
    expect(prisma.session.updateMany).not.toHaveBeenCalled();
  });

  it('revokes on a completely unknown secret', async () => {
    const { service, prisma } = setup({
      id: 's1',
      userId: 'u1',
      refreshTokenHash: sha256('new'),
      previousTokenHash: null,
      rotatedAt: null,
      expiresAt: future(),
    });
    expect(await service.rotate('s1.forged', {})).toBeNull();
    expect(prisma.session.deleteMany).toHaveBeenCalled();
  });

  it('deletes and rejects an expired session', async () => {
    const { service, prisma } = setup({
      id: 's1',
      userId: 'u1',
      refreshTokenHash: sha256('current'),
      previousTokenHash: null,
      rotatedAt: null,
      expiresAt: new Date(Date.now() - 1),
    });
    expect(await service.rotate('s1.current', {})).toBeNull();
    expect(prisma.session.deleteMany).toHaveBeenCalled();
  });

  it('rejects an unknown session without touching the database further', async () => {
    const { service, prisma } = setup(null);
    expect(await service.rotate('nope.secret', {})).toBeNull();
    expect(prisma.session.deleteMany).not.toHaveBeenCalled();
  });
});

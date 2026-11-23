import type { Request, Response } from 'express';
import { EventEmitter } from 'node:events';
import { AppLogger } from './app-logger.js';
import { requestContextMiddleware } from './request-context.js';

/** Runs `fn` inside a request context with the given incoming X-Request-Id. */
function insideRequest(id: string, fn: () => void): void {
  const req = {
    get: (name: string) => (name === 'x-request-id' ? id : undefined),
  } as unknown as Request;
  const res = Object.assign(new EventEmitter(), {
    setHeader: () => undefined,
  }) as unknown as Response;
  requestContextMiddleware({ accessLog: false })(req, res, fn);
}

describe('AppLogger', () => {
  let lines: string[];

  beforeEach(() => {
    lines = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      lines.push(String(chunk));
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('writes JSON lines with the request id and structured fields at the top level', () => {
    const logger = new AppLogger('json');
    insideRequest('req-12345678', () => {
      logger.log('Order paid', { orderId: 'o1' }, 'OrdersService');
    });
    const record = JSON.parse(lines.join('')) as Record<string, unknown>;
    expect(record).toMatchObject({
      level: 'log',
      message: 'Order paid',
      context: 'OrdersService',
      orderId: 'o1',
      requestId: 'req-12345678',
    });
  });

  it('omits the request id outside a request', () => {
    new AppLogger('json').log('Started', 'Bootstrap');
    const record = JSON.parse(lines.join('')) as Record<string, unknown>;
    expect(record).not.toHaveProperty('requestId');
  });

  it('masks secrets in logged objects', () => {
    new AppLogger('json').log(
      'Login',
      { email: 'a@b.c', password: 'hunter2', nested: { token: 't' } },
      'Auth',
    );
    const out = lines.join('');
    expect(out).not.toContain('hunter2');
    expect(out).not.toContain('"t"');
    expect(out).toContain('a@b.c');
  });

  it('shows a short request id in text mode', () => {
    const logger = new AppLogger('text');
    insideRequest('abcdef12-3456', () => logger.log('Hello', 'Ctx'));
    expect(lines.join('')).toContain('(abcdef12)');
  });
});

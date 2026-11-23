import { ConsoleLogger, type LogLevel } from '@nestjs/common';
import { currentRequestId } from './request-context.js';

/** Keys masked wherever they appear in logged objects. */
const REDACTED_KEYS = [
  'password',
  'passwordHash',
  'token',
  'refreshToken',
  'accessToken',
  'secret',
  'authorization',
  'cookie',
  'razorpaySignature',
];

/**
 * Nest's console logger, plus the current request id on every line.
 *
 * - `json` (the production default): one JSON object per line, for log
 *   collectors. Structured fields passed after the message
 *   (`logger.log('Paid', { orderId })`) become top-level keys.
 * - `text`: Nest's readable coloured format, for local development.
 *
 * Log levels follow Nest's `NEST_LOG_LEVEL` variable (for example `log` hides
 * debug and verbose lines).
 */
export class AppLogger extends ConsoleLogger {
  constructor(format: 'json' | 'text') {
    super({
      json: format === 'json',
      flattenParams: true,
      redact: REDACTED_KEYS,
    });
  }

  protected override getJsonLogObject(
    message: unknown,
    options: {
      context: string;
      logLevel: LogLevel;
      writeStreamType?: 'stdout' | 'stderr';
      errorStack?: unknown;
      params?: Record<string, unknown>;
      error?: Error;
    },
  ) {
    const object = super.getJsonLogObject(message, options);
    const requestId = currentRequestId();
    if (requestId && !('requestId' in object)) object.requestId = requestId;
    return object;
  }

  protected override formatContext(context: string): string {
    const requestId = currentRequestId();
    const base = super.formatContext(context);
    return requestId ? `${base}(${requestId.slice(0, 8)}) ` : base;
  }
}

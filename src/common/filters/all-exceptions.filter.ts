import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';

/**
 * The one error shape every API response uses:
 *
 *   { "error": { "code": "NOT_FOUND", "message": "…", "details"?: [...] } }
 *
 * Throw a Nest HttpException anywhere. To set a specific machine-readable
 * code, pass an object: `new ConflictException({ code: 'SLUG_TAKEN', message: '…' })`.
 * Unexpected errors become a generic 500. Their details are logged and never
 * sent to the client.
 */
export interface ErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();

    const { status, body } = toErrorResponse(exception);

    if (status >= 500) {
      const where = `${req.method} ${req.originalUrl} → ${status}`;
      if (exception instanceof HttpException) {
        // An intentional 5xx (e.g. health check: DB down). The stack trace adds nothing.
        this.logger.warn(`${where}: ${exception.message}`);
      } else {
        this.logger.error(
          where,
          exception instanceof Error ? exception.stack : String(exception),
        );
      }
    }

    res.status(status).json(body);
  }
}

export function toErrorResponse(exception: unknown): {
  status: number;
  body: ErrorBody;
} {
  if (!(exception instanceof HttpException)) {
    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      body: {
        error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' },
      },
    };
  }

  const status = exception.getStatus();
  const response = exception.getResponse();
  const fallbackCode = codeForStatus(status);

  if (typeof response === 'string') {
    return {
      status,
      body: { error: { code: fallbackCode, message: response } },
    };
  }

  const r = response as Record<string, unknown>;
  // Nest's built-in exceptions use { message: string | string[], error, statusCode }.
  const rawMessage = r['message'];
  const message =
    typeof rawMessage === 'string'
      ? rawMessage
      : Array.isArray(rawMessage)
        ? 'Request validation failed'
        : exception.message;
  const details =
    r['details'] ?? (Array.isArray(rawMessage) ? rawMessage : undefined);
  const code = typeof r['code'] === 'string' ? r['code'] : fallbackCode;

  return {
    status,
    body: {
      error: { code, message, ...(details !== undefined && { details }) },
    },
  };
}

function codeForStatus(status: number): string {
  // HttpStatus is a numeric enum, so it maps 404 → 'NOT_FOUND', and so on.
  const name = (HttpStatus as unknown as Record<number, string | undefined>)[
    status
  ];
  return name ?? (status >= 500 ? 'INTERNAL_ERROR' : 'ERROR');
}

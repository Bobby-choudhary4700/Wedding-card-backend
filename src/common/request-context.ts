import { Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';

interface RequestContext {
  requestId: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

/** The id of the HTTP request being handled, if any. AppLogger adds it to every log line. */
export function currentRequestId(): string | undefined {
  return storage.getStore()?.requestId;
}

/** Ids accepted from an upstream proxy. Anything else is replaced, so logs can't be injected into. */
const INCOMING_ID = /^[\w.:-]{8,128}$/;

export const REQUEST_ID_HEADER = 'x-request-id';

/**
 * Gives every request an id, returns it as `X-Request-Id`, and logs one line
 * per request when it finishes. The logged path never includes the query
 * string, because some URLs carry secrets there (upload tokens, OAuth codes).
 */
export function requestContextMiddleware(options: { accessLog: boolean }) {
  const logger = new Logger('HTTP');

  return (req: Request, res: Response, next: NextFunction): void => {
    const incoming = req.get(REQUEST_ID_HEADER);
    const requestId =
      incoming && INCOMING_ID.test(incoming) ? incoming : randomUUID();
    res.setHeader('X-Request-Id', requestId);

    if (options.accessLog) {
      const started = performance.now();
      res.on('finish', () => {
        const path = req.originalUrl.split('?')[0];
        const status = res.statusCode;
        const durationMs = Math.round(performance.now() - started);
        const userId = (req as { user?: { id?: string } }).user?.id;
        const fields = {
          requestId,
          method: req.method,
          path,
          status,
          durationMs,
          ip: req.ip,
          ...(userId && { userId }),
        };
        const line = `${req.method} ${path} ${status} ${durationMs}ms`;
        // Health checks run every few seconds behind a load balancer; keep them out of the default log.
        if (path.endsWith('/health')) logger.debug(line, fields);
        else if (status >= 500) logger.error(line, fields);
        else if (status >= 400) logger.warn(line, fields);
        else logger.log(line, fields);
      });
    }

    storage.run({ requestId }, next);
  };
}

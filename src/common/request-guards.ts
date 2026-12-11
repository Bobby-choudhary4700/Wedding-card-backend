import type { NextFunction, Request, Response } from 'express';

const DEFAULT_JSON_LIMIT = 256 * 1024;
const LARGE_JSON_LIMIT = 1024 * 1024;
/** Routes that accept large JSON bodies: admins sending a design's HTML. */
const LARGE_JSON_PATHS = ['/v1/admin/templates'];

/**
 * Keeps JSON and form bodies at 256 kB, except on the routes above. The
 * body parser itself allows 1 MB, which only those routes need. Other
 * bodies (asset uploads) are streamed and limited by their handler.
 */
export function jsonSizeGuard(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const type = req.headers['content-type'] ?? '';
  if (!/json|x-www-form-urlencoded/i.test(type)) return next();
  const length = Number(req.headers['content-length'] ?? 0);
  const limit = LARGE_JSON_PATHS.some((p) => req.path.startsWith(p))
    ? LARGE_JSON_LIMIT
    : DEFAULT_JSON_LIMIT;
  if (length > limit) {
    res.status(413).json({
      error: { code: 'PAYLOAD_TOO_LARGE', message: 'The request is too large' },
    });
    return;
  }
  next();
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Refuses state-changing requests sent by a browser from any origin but our
 * own apps (the website and the admin app). Invitations live on subdomains
 * of the site, which count as "same-site" for SameSite cookies, so this
 * closes that gap.
 *
 * Requests without an Origin header (server-to-server: the Next.js server,
 * Razorpay webhooks, tests) are allowed; browsers always send Origin on
 * cross-origin writes. Sandboxed pages send "null", which is refused.
 */
export function sameOriginWrites(appUrls: readonly string[]) {
  const allowed = new Set(appUrls.map((url) => new URL(url).origin));
  return (req: Request, res: Response, next: NextFunction): void => {
    const origin = req.headers.origin;
    if (SAFE_METHODS.has(req.method) || !origin || allowed.has(origin)) {
      return next();
    }
    res.status(403).json({
      error: {
        code: 'FORBIDDEN_ORIGIN',
        message: 'This request did not come from the site',
      },
    });
  };
}

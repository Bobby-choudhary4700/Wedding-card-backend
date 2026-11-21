export const DEFAULT_AFTER_LOGIN = '/dashboard';

/**
 * Returns `input` when it's a same-site relative path such as
 * `/dashboard/checkout/royal`, and the dashboard otherwise. This prevents
 * open redirects like `?next=https://evil.com`, `//evil.com` or `/\evil.com`.
 *
 * The frontend has an identical copy in src/lib/auth/next-path.ts. Keep them in sync.
 */
export function safeNextPath(input: unknown): string {
  if (typeof input !== 'string' || input.length === 0 || input.length > 512) {
    return DEFAULT_AFTER_LOGIN;
  }
  if (!input.startsWith('/') || input.startsWith('//')) {
    return DEFAULT_AFTER_LOGIN;
  }
  // Backslashes and control characters can be normalised by browsers into "//".
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000-\u001f\u007f]/.test(input)) {
    return DEFAULT_AFTER_LOGIN;
  }
  return input;
}

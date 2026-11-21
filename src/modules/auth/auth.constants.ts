export const ACCESS_COOKIE = 'access_token';
export const REFRESH_COOKIE = 'refresh_token';
export const GOOGLE_OAUTH_COOKIE = 'oauth_google';

export const IS_PUBLIC_KEY = 'auth:isPublic';
export const ROLES_KEY = 'auth:roles';

export const EMAIL_VERIFY_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000; // 1 hour
export const GOOGLE_STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes

/** How long a just-rotated refresh token is still accepted (concurrent refreshes from two tabs). */
export const REFRESH_REUSE_GRACE_MS = 30 * 1000;

/** Per-IP limit for each sensitive auth route (login, register, forgot password, …). */
export const AUTH_ROUTE_LIMIT = { limit: 10, ttl: 60_000 };

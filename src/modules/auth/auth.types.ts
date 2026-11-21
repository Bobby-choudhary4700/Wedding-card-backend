import type { Role } from '../../generated/prisma/client.js';

/** Claims inside the short-lived access JWT. */
export interface AccessTokenPayload {
  sub: string;
  role: Role;
  /** Session id, so a request can be tied back to the device's session. */
  sid: string;
}

/** What guards attach to `request.user` for authenticated requests. */
export interface AuthUser {
  id: string;
  role: Role;
  sessionId: string;
}

/** Request details stored on a session, to show "signed in devices" later. */
export interface ClientMeta {
  ip?: string;
  userAgent?: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Set by JwtAuthGuard on authenticated requests. */
      user?: AuthUser;
    }
  }
}

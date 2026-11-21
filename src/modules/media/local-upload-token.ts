import { createHmac } from 'node:crypto';
import { safeEqual } from '../../common/crypto.js';

/**
 * Signed, expiring tokens for development uploads to local disk: the local
 * equivalent of an R2 presigned URL. Format: "<expiresAtSeconds>.<hmac>".
 */
export function signUploadToken(
  mediaId: string,
  secret: string,
  ttlSeconds: number,
  now = Date.now(),
): string {
  const exp = Math.floor(now / 1000) + ttlSeconds;
  return `${exp}.${mac(mediaId, exp, secret)}`;
}

export function verifyUploadToken(
  mediaId: string,
  token: string | undefined,
  secret: string,
  now = Date.now(),
): boolean {
  if (!token) return false;
  const [expRaw, sig] = token.split('.');
  const exp = Number(expRaw);
  if (!Number.isInteger(exp) || !sig) return false;
  if (exp * 1000 < now) return false;
  return safeEqual(mac(mediaId, exp, secret), sig);
}

function mac(mediaId: string, exp: number, secret: string): string {
  return createHmac('sha256', secret)
    .update(`media-upload:${mediaId}:${exp}`)
    .digest('base64url');
}

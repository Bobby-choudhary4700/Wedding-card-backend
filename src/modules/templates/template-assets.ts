import { createHash } from 'node:crypto';

/**
 * Files a design may use, by extension. The stored Content-Type always
 * comes from this table, never from the upload, and files are served with
 * nosniff.
 */
const MB = 1024 * 1024;
export const ASSET_TYPES: Record<string, { mime: string; maxBytes: number }> = {
  png: { mime: 'image/png', maxBytes: 5 * MB },
  jpg: { mime: 'image/jpeg', maxBytes: 5 * MB },
  jpeg: { mime: 'image/jpeg', maxBytes: 5 * MB },
  webp: { mime: 'image/webp', maxBytes: 5 * MB },
  avif: { mime: 'image/avif', maxBytes: 5 * MB },
  gif: { mime: 'image/gif', maxBytes: 5 * MB },
  svg: { mime: 'image/svg+xml', maxBytes: 1 * MB },
  woff2: { mime: 'font/woff2', maxBytes: 2 * MB },
  woff: { mime: 'font/woff', maxBytes: 2 * MB },
  ttf: { mime: 'font/ttf', maxBytes: 2 * MB },
  otf: { mime: 'font/otf', maxBytes: 2 * MB },
  mp3: { mime: 'audio/mpeg', maxBytes: 10 * MB },
  m4a: { mime: 'audio/mp4', maxBytes: 10 * MB },
  ogg: { mime: 'audio/ogg', maxBytes: 10 * MB },
  mp4: { mime: 'video/mp4', maxBytes: 20 * MB },
  webm: { mime: 'video/webm', maxBytes: 20 * MB },
  js: { mime: 'text/javascript', maxBytes: 1 * MB },
  css: { mime: 'text/css', maxBytes: 1 * MB },
};

export const MAX_ASSETS_PER_TEMPLATE = 60;

/** "marigold-left.png": letters, digits, dots, hyphens, underscores, and a known extension. */
const ASSET_NAME = /^[a-z0-9][a-z0-9._-]{0,78}\.([a-z0-9]{2,5})$/i;

/** An asset with one of these names is also the design's catalog picture. */
export const THUMBNAIL_NAME = /^thumbnail\.(webp|png|jpe?g|avif)$/i;

/** The type for a valid asset name, or null. */
export function assetType(
  name: string,
): { mime: string; maxBytes: number } | null {
  const m = ASSET_NAME.exec(name);
  if (!m || name.includes('..')) return null;
  return ASSET_TYPES[m[1].toLowerCase()] ?? null;
}

/** templates/<templateId>/<12 hex of SHA-256>-<name>: new content, new key, cacheable forever. */
export function assetKey(
  templateId: string,
  name: string,
  body: Buffer,
): string {
  const digest = createHash('sha256').update(body).digest('hex').slice(0, 12);
  return `templates/${templateId}/${digest}-${name}`;
}

export const ASSET_EXTENSIONS = Object.keys(ASSET_TYPES);

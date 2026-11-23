/** Photo types we accept, and the file extension each is stored with. */
export const IMAGE_TYPES = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
} as const;

export type ImageType = keyof typeof IMAGE_TYPES;

/** The editor compresses photos before upload; this is a generous ceiling. */
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

/** Photos per invitation (covers, galleries, list items combined). */
export const MAX_MEDIA_PER_INVITATION = 60;

/** How long an upload URL stays valid. */
export const UPLOAD_URL_TTL_SECONDS = 10 * 60;

/** Uploads still unconfirmed after this long are abandoned (the upload URL expired long ago). */
export const UNCONFIRMED_MEDIA_TTL_MS = 60 * 60 * 1000;

/**
 * Photos younger than this are never treated as unused, so one that was just
 * uploaded is safe while its invitation's autosave catches up.
 */
export const UNUSED_MEDIA_GRACE_MS = 24 * 60 * 60 * 1000;

/** Rows read per query by the cleanup job. */
export const CLEANUP_PAGE_SIZE = 500;

/** Path (via the frontend's /api rewrite) where development uploads are served. */
export const LOCAL_FILES_PATH = '/api/v1/media/files/';

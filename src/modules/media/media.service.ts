import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { randomToken } from '../../common/crypto.js';
import type { Env } from '../../config/env.schema.js';
import type { Media } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { StorageService } from '../storage/storage.service.js';
import { signUploadToken, verifyUploadToken } from './local-upload-token.js';
import {
  CLEANUP_PAGE_SIZE,
  IMAGE_TYPES,
  LOCAL_FILES_PATH,
  MAX_MEDIA_PER_INVITATION,
  UNCONFIRMED_MEDIA_TTL_MS,
  UNUSED_MEDIA_GRACE_MS,
  UPLOAD_URL_TTL_SECONDS,
  type ImageType,
} from './media.constants.js';

export interface UploadTicket {
  mediaId: string;
  /** PUT the file here. Absolute for R2, or a same-site /api path in development. */
  uploadUrl: string;
  /** Send exactly these headers with the PUT (the browser adds Content-Length itself). */
  headers: { 'content-type': string };
  expiresAt: string;
}

export interface ConfirmedMedia {
  id: string;
  url: string;
}

export type StorageMode = 'r2' | 'local' | 'disabled';
type Mode = StorageMode;

/**
 * Photo uploads for invitations. Files go straight from the browser to
 * storage, never through the API:
 *   1. createUpload → a short-lived upload URL (signed type and size)
 *   2. the browser PUTs the file there
 *   3. confirm → we check the file arrived, then it can be used
 *
 * Storage is Cloudflare R2. Without R2, and only outside production, files
 * go to a local folder with the same flow, so the editor works out of the box.
 */
@Injectable()
export class MediaService {
  private readonly logger = new Logger(MediaService.name);
  private readonly mode: Mode;
  private readonly localDir: string;
  private readonly secret: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    config: ConfigService<Env, true>,
  ) {
    const production = config.get('NODE_ENV', { infer: true }) === 'production';
    this.mode = storage.isEnabled ? 'r2' : production ? 'disabled' : 'local';
    this.localDir = path.resolve(
      config.get('LOCAL_UPLOADS_DIR', { infer: true }),
    );
    this.secret = config.get('JWT_ACCESS_SECRET', { infer: true });
    if (this.mode === 'local') {
      this.logger.warn(
        `R2 not configured: development uploads are stored in ${this.localDir}`,
      );
    }
  }

  /** URL prefixes a user's own photos can have. Invitation saves accept only these. */
  allowedImagePrefixes(userId: string): string[] {
    const own = `users/${userId}/`;
    if (this.mode === 'r2') {
      const base = this.storage.publicUrl(own);
      return base ? [base] : [];
    }
    if (this.mode === 'local') return [`${LOCAL_FILES_PATH}${own}`];
    return [];
  }

  async createUpload(
    userId: string,
    input: { invitationId: string; contentType: ImageType; size: number },
  ): Promise<UploadTicket> {
    if (this.mode === 'disabled') {
      throw new BadRequestException({
        code: 'UPLOADS_UNAVAILABLE',
        message: 'Photo uploads are not available right now',
      });
    }
    const invitation = await this.prisma.invitation.findFirst({
      where: { id: input.invitationId, userId },
      select: { id: true, _count: { select: { media: true } } },
    });
    if (!invitation)
      throw notFound('INVITATION_NOT_FOUND', 'Invitation not found');
    if (invitation._count.media >= MAX_MEDIA_PER_INVITATION) {
      throw new ConflictException({
        code: 'TOO_MANY_PHOTOS',
        message: `An invitation can have up to ${MAX_MEDIA_PER_INVITATION} photos. Remove some to add more.`,
      });
    }

    const key = `users/${userId}/invitations/${invitation.id}/${randomToken(12)}.${IMAGE_TYPES[input.contentType]}`;
    const media = await this.prisma.media.create({
      data: {
        userId,
        invitationId: invitation.id,
        key,
        mimeType: input.contentType,
        sizeBytes: input.size,
      },
    });

    if (this.mode === 'r2') {
      const signed = await this.storage.presignUpload({
        key,
        contentType: input.contentType,
        contentLength: input.size,
        expiresInSeconds: UPLOAD_URL_TTL_SECONDS,
      });
      return {
        mediaId: media.id,
        uploadUrl: signed.url,
        headers: { 'content-type': input.contentType },
        expiresAt: signed.expiresAt,
      };
    }

    const token = signUploadToken(
      media.id,
      this.secret,
      UPLOAD_URL_TTL_SECONDS,
    );
    return {
      mediaId: media.id,
      uploadUrl: `/api/v1/media/local/${media.id}?token=${encodeURIComponent(token)}`,
      headers: { 'content-type': input.contentType },
      expiresAt: new Date(
        Date.now() + UPLOAD_URL_TTL_SECONDS * 1000,
      ).toISOString(),
    };
  }

  /** Checks the file really arrived (and is the promised size), then marks it usable. */
  async confirm(userId: string, mediaId: string): Promise<ConfirmedMedia> {
    const media = await this.ownMedia(userId, mediaId);
    if (!media.confirmedAt) {
      const actual = await this.storedSize(media.key);
      if (actual === null) {
        throw new BadRequestException({
          code: 'UPLOAD_MISSING',
          message: 'The photo has not finished uploading',
        });
      }
      if (actual !== media.sizeBytes) {
        await this.deleteStored(media.key);
        await this.prisma.media.delete({ where: { id: media.id } });
        throw new BadRequestException({
          code: 'UPLOAD_SIZE_MISMATCH',
          message:
            'The uploaded photo was not the expected size. Please try again.',
        });
      }
      await this.prisma.media.update({
        where: { id: media.id },
        data: { confirmedAt: new Date() },
      });
    }
    return { id: media.id, url: this.publicUrl(media.key) };
  }

  async remove(userId: string, mediaId: string): Promise<void> {
    const media = await this.ownMedia(userId, mediaId);
    await this.deleteStored(media.key);
    await this.prisma.media.delete({ where: { id: media.id } });
  }

  // ── Cleanup (run by the scheduled maintenance job) ───────────────────

  /**
   * Deletes photos that can never be shown:
   *   - uploads that were never confirmed (the browser gave up or failed), and
   *   - confirmed photos, older than a grace period, that none of the owner's
   *     invitations reference any more (replaced or removed in the editor).
   *
   * "Referenced" means some string anywhere in one of the owner's invitations
   * ends with the photo's storage key. That deliberately ignores the template
   * schema and the public URL's domain, so a schema change or a new CDN
   * domain can never make photos that are in use look unused.
   *
   * It also frees slots under the per-invitation photo limit, which counts
   * every stored photo. Pass `userId` to clean up one account only.
   */
  async cleanUp(
    options: { now?: Date; userId?: string } = {},
  ): Promise<{ unconfirmed: number; unused: number }> {
    if (this.mode === 'disabled') return { unconfirmed: 0, unused: 0 };
    const now = options.now ?? new Date();
    const owner = options.userId ? { userId: options.userId } : {};
    const unconfirmed = await this.purgeEach(
      { ...owner, confirmedAt: null },
      new Date(now.getTime() - UNCONFIRMED_MEDIA_TTL_MS),
      (page) => Promise.resolve(page),
    );

    const referencedByUser = new Map<string, string[]>();
    const unused = await this.purgeEach(
      { ...owner, confirmedAt: { not: null } },
      new Date(now.getTime() - UNUSED_MEDIA_GRACE_MS),
      async (page) => {
        const stale: typeof page = [];
        for (const media of page) {
          let strings = referencedByUser.get(media.userId);
          if (!strings) {
            strings = await this.stringsInInvitations(media.userId);
            referencedByUser.set(media.userId, strings);
          }
          if (!strings.some((s) => s.endsWith(media.key))) stale.push(media);
        }
        return stale;
      },
    );
    return { unconfirmed, unused };
  }

  /**
   * Walks every matching row created before `before`, in id order (so rows
   * kept in one page never block later pages), and deletes the ones `pick`
   * returns. Returns how many were deleted.
   */
  private async purgeEach(
    where: { userId?: string; confirmedAt: null | { not: null } },
    before: Date,
    pick: (
      page: { id: string; key: string; userId: string }[],
    ) => Promise<{ id: string; key: string; userId: string }[]>,
  ): Promise<number> {
    let deleted = 0;
    let after: string | undefined;
    for (;;) {
      const page = await this.prisma.media.findMany({
        where: {
          ...where,
          createdAt: { lt: before },
          ...(after && { id: { gt: after } }),
        },
        select: { id: true, key: true, userId: true },
        orderBy: { id: 'asc' },
        take: CLEANUP_PAGE_SIZE,
      });
      if (page.length === 0) return deleted;
      after = page[page.length - 1].id;

      const doomed = await pick(page);
      const removed: string[] = [];
      for (const media of doomed) {
        // Keep the row if the file couldn't be deleted, so the next run retries it.
        if (await this.tryDeleteStored(media.key)) removed.push(media.id);
      }
      if (removed.length > 0) {
        const result = await this.prisma.media.deleteMany({
          where: { id: { in: removed } },
        });
        deleted += result.count;
      }
      if (page.length < CLEANUP_PAGE_SIZE) return deleted;
    }
  }

  /**
   * Deletes stored files whose rows were already removed in a transaction
   * (refunds, account deletion). Never throws: a failure is logged with the
   * key, since the row that would let the cleanup job retry is gone.
   */
  async deleteFiles(keys: string[]): Promise<void> {
    if (this.mode === 'disabled') return;
    for (const key of keys) await this.tryDeleteStored(key);
  }

  /** Every string value in all of a user's invitations. */
  private async stringsInInvitations(userId: string): Promise<string[]> {
    const invitations = await this.prisma.invitation.findMany({
      where: { userId },
      select: { data: true },
    });
    const strings: string[] = [];
    const walk = (value: unknown): void => {
      if (typeof value === 'string') strings.push(value);
      else if (Array.isArray(value)) value.forEach(walk);
      else if (value !== null && typeof value === 'object')
        Object.values(value).forEach(walk);
    };
    invitations.forEach((inv) => walk(inv.data));
    return strings;
  }

  private async tryDeleteStored(key: string): Promise<boolean> {
    try {
      if (this.mode === 'r2') await this.storage.deleteObject(key);
      else await rm(this.localPath(key), { force: true });
      return true;
    } catch (error) {
      this.logger.warn(
        `Could not delete stored photo ${key}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }

  // ── Development (local disk) ─────────────────────────────────────────

  /** Receives a development upload: the local stand-in for a PUT to R2. */
  async receiveLocalUpload(
    mediaId: string,
    token: string | undefined,
    contentType: string | undefined,
    body: Readable,
  ): Promise<void> {
    if (this.mode !== 'local') throw notFound('NOT_FOUND', 'Not found');
    if (!verifyUploadToken(mediaId, token, this.secret)) {
      throw new ForbiddenException({
        code: 'INVALID_UPLOAD_TOKEN',
        message: 'This upload link is invalid or has expired',
      });
    }
    const media = await this.prisma.media.findUnique({
      where: { id: mediaId },
    });
    if (!media || media.confirmedAt) throw notFound('NOT_FOUND', 'Not found');
    if ((contentType ?? '').split(';')[0].trim() !== media.mimeType) {
      throw new BadRequestException({
        code: 'CONTENT_TYPE_MISMATCH',
        message: `Expected ${media.mimeType}`,
      });
    }

    const file = this.localPath(media.key);
    await mkdir(path.dirname(file), { recursive: true });
    let received = 0;
    const limiter = new Transform({
      transform(chunk: Buffer, _enc, done) {
        received += chunk.length;
        if (received > media.sizeBytes) {
          done(
            new PayloadTooLargeException({
              code: 'UPLOAD_TOO_LARGE',
              message: 'File is larger than declared',
            }),
          );
        } else {
          done(null, chunk);
        }
      },
    });
    try {
      await pipeline(body, limiter, createWriteStream(file));
    } catch (error) {
      await rm(file, { force: true });
      throw error;
    }
  }

  /**
   * Serves a development file: a confirmed customer photo, or a design's
   * asset (templates/…). Unknown or unconfirmed keys 404.
   */
  async openLocalFile(key: string): Promise<{
    stream: Readable;
    mimeType: string;
    sizeBytes: number;
    isTemplateAsset: boolean;
  }> {
    if (this.mode !== 'local') throw notFound('NOT_FOUND', 'Not found');
    if (key.startsWith('templates/')) {
      const asset = await this.prisma.templateAsset.findUnique({
        where: { key },
      });
      if (!asset) throw notFound('NOT_FOUND', 'Not found');
      return {
        stream: createReadStream(this.localPath(asset.key)),
        mimeType: asset.mimeType,
        sizeBytes: asset.sizeBytes,
        isTemplateAsset: true,
      };
    }
    const media = await this.prisma.media.findUnique({ where: { key } });
    if (!media?.confirmedAt) throw notFound('NOT_FOUND', 'Not found');
    return {
      stream: createReadStream(this.localPath(media.key)),
      mimeType: media.mimeType,
      sizeBytes: media.sizeBytes,
      isTemplateAsset: false,
    };
  }

  /** 'r2', 'local' (development without R2) or 'disabled' (production without R2). */
  get storageMode(): Mode {
    return this.mode;
  }

  /**
   * Stores a file the API received itself (design assets, which admins
   * upload through the API rather than with a presigned URL).
   */
  async writeFile(
    key: string,
    body: Buffer,
    contentType: string,
  ): Promise<void> {
    if (this.mode === 'r2') {
      await this.storage.putObject(key, body, contentType);
      return;
    }
    if (this.mode === 'local') {
      const file = this.localPath(key);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, body);
      return;
    }
    throw new BadRequestException({
      code: 'UPLOADS_UNAVAILABLE',
      message: 'File storage is not configured',
    });
  }

  // ── helpers ──────────────────────────────────────────────────────────

  publicUrl(key: string): string {
    if (this.mode === 'r2') return this.storage.publicUrl(key) ?? '';
    return `${LOCAL_FILES_PATH}${key}`;
  }

  private async ownMedia(userId: string, mediaId: string): Promise<Media> {
    const media = await this.prisma.media.findFirst({
      where: { id: mediaId, userId },
    });
    if (!media) throw notFound('MEDIA_NOT_FOUND', 'Photo not found');
    return media;
  }

  private async storedSize(key: string): Promise<number | null> {
    if (this.mode === 'r2')
      return (await this.storage.headObject(key))?.size ?? null;
    try {
      return (await stat(this.localPath(key))).size;
    } catch {
      return null;
    }
  }

  private async deleteStored(key: string): Promise<void> {
    if (this.mode === 'r2')
      await this.storage.deleteObject(key).catch(() => undefined);
    else await rm(this.localPath(key), { force: true });
  }

  /** Resolves a key inside the uploads folder. Anything escaping it is rejected. */
  localPath(key: string): string {
    const full = path.resolve(this.localDir, key);
    if (!full.startsWith(this.localDir + path.sep)) {
      throw new BadRequestException({
        code: 'INVALID_KEY',
        message: 'Invalid file key',
      });
    }
    return full;
  }
}

function notFound(code: string, message: string) {
  return new NotFoundException({ code, message });
}

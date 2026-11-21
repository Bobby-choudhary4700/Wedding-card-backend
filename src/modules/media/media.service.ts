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
import { mkdir, rm, stat } from 'node:fs/promises';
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
  IMAGE_TYPES,
  LOCAL_FILES_PATH,
  MAX_MEDIA_PER_INVITATION,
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

type Mode = 'r2' | 'local' | 'disabled';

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

  /** Serves a confirmed development upload. Unknown or unconfirmed keys 404. */
  async openLocalFile(
    key: string,
  ): Promise<{ stream: Readable; media: Media }> {
    if (this.mode !== 'local') throw notFound('NOT_FOUND', 'Not found');
    const media = await this.prisma.media.findUnique({ where: { key } });
    if (!media?.confirmedAt) throw notFound('NOT_FOUND', 'Not found');
    return { stream: createReadStream(this.localPath(media.key)), media };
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

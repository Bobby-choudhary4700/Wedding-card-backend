import {
  DeleteObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.schema.js';
import { buildPublicUrl, createR2Client } from './r2-client.js';

export interface PresignedUpload {
  url: string;
  /** Headers the browser must send with the PUT, exactly as signed. */
  headers: { 'content-type': string; 'content-length': string };
  expiresAt: string;
}

/**
 * Cloudflare R2 object storage. Optional until Phase 5. Without R2 config,
 * `isEnabled` is false, uploads throw 503, and public URLs are null.
 */
@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);
  private readonly client: S3Client | null;
  private readonly bucket: string | null;
  private readonly publicBaseUrl: string | null;

  constructor(config: ConfigService<Env, true>) {
    const accountId = config.get('R2_ACCOUNT_ID', { infer: true });
    const accessKeyId = config.get('R2_ACCESS_KEY_ID', { infer: true });
    const secretAccessKey = config.get('R2_SECRET_ACCESS_KEY', { infer: true });
    const bucket = config.get('R2_BUCKET', { infer: true });
    this.publicBaseUrl = config.get('R2_PUBLIC_URL', { infer: true }) ?? null;

    if (accountId && accessKeyId && secretAccessKey && bucket) {
      this.client = createR2Client({
        accountId,
        accessKeyId,
        secretAccessKey,
        bucket,
      });
      this.bucket = bucket;
    } else {
      this.client = null;
      this.bucket = null;
      this.logger.warn('R2 is not configured: uploads are disabled.');
    }
  }

  get isEnabled(): boolean {
    return this.client !== null;
  }

  /** Public URL for an object key, or null if there's no key or no public base URL. */
  publicUrl(key: string | null | undefined): string | null {
    if (!key || !this.publicBaseUrl) return null;
    return buildPublicUrl(this.publicBaseUrl, key);
  }

  /**
   * A short-lived URL the browser can PUT one file to. Content-Type and
   * Content-Length are part of the signature, so the browser can't swap the
   * file type or upload a bigger file than was approved.
   */
  async presignUpload(params: {
    key: string;
    contentType: string;
    contentLength: number;
    expiresInSeconds?: number;
  }): Promise<PresignedUpload> {
    const { client, bucket } = this.require();
    const expiresIn = params.expiresInSeconds ?? 300;
    const url = await getSignedUrl(
      client,
      new PutObjectCommand({
        Bucket: bucket,
        Key: params.key,
        ContentType: params.contentType,
        ContentLength: params.contentLength,
      }),
      {
        expiresIn,
        signableHeaders: new Set(['content-type', 'content-length']),
      },
    );
    return {
      url,
      headers: {
        'content-type': params.contentType,
        'content-length': String(params.contentLength),
      },
      expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
    };
  }

  async putObject(
    key: string,
    body: Uint8Array,
    contentType: string,
    cacheControl = 'public, max-age=31536000, immutable',
  ): Promise<void> {
    const { client, bucket } = this.require();
    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        CacheControl: cacheControl,
      }),
    );
  }

  /** Size and type of a stored object, or null if it doesn't exist. */
  async headObject(
    key: string,
  ): Promise<{ size: number; contentType?: string } | null> {
    const { client, bucket } = this.require();
    try {
      const head = await client.send(
        new HeadObjectCommand({ Bucket: bucket, Key: key }),
      );
      return { size: head.ContentLength ?? 0, contentType: head.ContentType };
    } catch (error) {
      if ((error as { name?: string }).name === 'NotFound') return null;
      throw error;
    }
  }

  async deleteObject(key: string): Promise<void> {
    const { client, bucket } = this.require();
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  }

  private require(): { client: S3Client; bucket: string } {
    if (!this.client || !this.bucket) {
      throw new ServiceUnavailableException({
        code: 'STORAGE_UNAVAILABLE',
        message: 'File storage is not configured',
      });
    }
    return { client: this.client, bucket: this.bucket };
  }
}

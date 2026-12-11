import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import type { Readable } from 'node:stream';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AdminAuditService } from '../audit/admin-audit.service.js';
import { MediaService } from '../media/media.service.js';
import {
  ASSET_EXTENSIONS,
  MAX_ASSETS_PER_TEMPLATE,
  THUMBNAIL_NAME,
  assetKey,
  assetType,
} from './template-assets.js';
import { CatalogCacheService } from './catalog-cache.service.js';
import { TemplatePagesService } from './template-pages.service.js';

export interface TemplateAssetInfo {
  name: string;
  url: string;
  mimeType: string;
  sizeBytes: number;
  updatedAt: string;
}

/**
 * A design's files (images, fonts, music, scripts). Admins upload them
 * through the API (they're few and small), and the HTML refers to them by
 * name: {{ 'marigold.png' | asset_url }}. Re-uploading a name replaces it.
 */
@Injectable()
export class TemplateAssetsService {
  private readonly logger = new Logger(TemplateAssetsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaService,
    private readonly pages: TemplatePagesService,
    private readonly audit: AdminAuditService,
    private readonly catalogCache: CatalogCacheService,
  ) {}

  async list(templateId: string): Promise<TemplateAssetInfo[]> {
    const rows = await this.prisma.templateAsset.findMany({
      where: { templateId },
      orderBy: { name: 'asc' },
    });
    return rows.map((a) => ({
      name: a.name,
      url: this.pages.absoluteFileUrl(a.key),
      mimeType: a.mimeType,
      sizeBytes: a.sizeBytes,
      updatedAt: a.updatedAt.toISOString(),
    }));
  }

  async put(
    templateId: string,
    name: string,
    body: Readable,
    adminId: string,
  ): Promise<TemplateAssetInfo> {
    const type = assetType(name);
    if (!type) {
      throw new BadRequestException({
        code: 'INVALID_ASSET_NAME',
        message: `Use a name like "marigold.png": letters, numbers, dots, hyphens and underscores, ending in one of ${ASSET_EXTENSIONS.join(', ')}`,
      });
    }
    const template = await this.prisma.template.findUnique({
      where: { id: templateId },
      select: {
        id: true,
        slug: true,
        _count: { select: { assets: true } },
        assets: { where: { name }, select: { key: true } },
      },
    });
    if (!template) throw templateNotFound();
    const previous = template.assets[0]?.key ?? null;
    if (!previous && template._count.assets >= MAX_ASSETS_PER_TEMPLATE) {
      throw new ConflictException({
        code: 'TOO_MANY_ASSETS',
        message: `A design can have up to ${MAX_ASSETS_PER_TEMPLATE} files`,
      });
    }

    const buffer = await readLimited(body, type.maxBytes);
    if (buffer.length === 0) {
      throw new BadRequestException({
        code: 'EMPTY_FILE',
        message: 'The file is empty',
      });
    }
    const key = assetKey(template.id, name, buffer);
    await this.media.writeFile(key, buffer, type.mime);

    const asset = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.templateAsset.upsert({
        where: { templateId_name: { templateId: template.id, name } },
        create: {
          templateId: template.id,
          name,
          key,
          mimeType: type.mime,
          sizeBytes: buffer.length,
        },
        update: { key, mimeType: type.mime, sizeBytes: buffer.length },
      });
      if (THUMBNAIL_NAME.test(name)) {
        await tx.template.update({
          where: { id: template.id },
          data: { thumbnailKey: key },
        });
      }
      await this.audit.record(
        {
          adminId,
          action: 'template.asset_upload',
          targetType: 'TEMPLATE',
          targetId: template.id,
          details: { slug: template.slug, name, sizeBytes: buffer.length },
        },
        tx,
      );
      return saved;
    });
    if (previous && previous !== key) await this.media.deleteFiles([previous]);

    this.logger.log(`Asset ${name} uploaded for design ${template.slug}`, {
      templateId,
      adminId,
      sizeBytes: buffer.length,
    });
    // The thumbnail is the catalog picture.
    if (THUMBNAIL_NAME.test(name)) {
      await this.catalogCache.expire('template.asset_upload');
    }
    return {
      name: asset.name,
      url: this.pages.absoluteFileUrl(asset.key),
      mimeType: asset.mimeType,
      sizeBytes: asset.sizeBytes,
      updatedAt: asset.updatedAt.toISOString(),
    };
  }

  async remove(
    templateId: string,
    name: string,
    adminId: string,
  ): Promise<void> {
    const asset = await this.prisma.templateAsset.findUnique({
      where: { templateId_name: { templateId, name } },
      include: { template: { select: { slug: true, thumbnailKey: true } } },
    });
    if (!asset) {
      throw new NotFoundException({
        code: 'ASSET_NOT_FOUND',
        message: 'File not found',
      });
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.templateAsset.delete({ where: { id: asset.id } });
      if (asset.template.thumbnailKey === asset.key) {
        // Another thumbnail.* may still be there.
        const other = (
          await tx.templateAsset.findMany({
            where: { templateId },
            select: { name: true, key: true },
          })
        ).find((a) => THUMBNAIL_NAME.test(a.name));
        await tx.template.update({
          where: { id: templateId },
          data: { thumbnailKey: other?.key ?? null },
        });
      }
      await this.audit.record(
        {
          adminId,
          action: 'template.asset_delete',
          targetType: 'TEMPLATE',
          targetId: templateId,
          details: { slug: asset.template.slug, name },
        },
        tx,
      );
    });
    await this.media.deleteFiles([asset.key]);
    this.logger.log(
      `Asset ${name} deleted from design ${asset.template.slug}`,
      {
        templateId,
        adminId,
      },
    );
    if (THUMBNAIL_NAME.test(name)) {
      await this.catalogCache.expire('template.asset_delete');
    }
  }
}

function templateNotFound() {
  return new NotFoundException({
    code: 'TEMPLATE_NOT_FOUND',
    message: 'Design not found',
  });
}

/** Reads a request body into memory, refusing anything over `max` bytes. */
async function readLimited(body: Readable, max: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of body as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > max) {
      body.destroy();
      throw new PayloadTooLargeException({
        code: 'FILE_TOO_LARGE',
        message: `This kind of file can be up to ${Math.round(max / 1024 / 1024)} MB`,
      });
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

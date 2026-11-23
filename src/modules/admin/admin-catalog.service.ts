import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { UpdateTemplateInput } from './admin.schemas.js';

/**
 * Catalog edits: name, description, category, tags, price, visibility,
 * order and SEO text. Once a design exists these belong to the admin, and
 * `pnpm db:seed` no longer overwrites them (see syncTemplates).
 *
 * A new price applies to checkouts started afterwards; orders already
 * created keep the amount they were created with.
 */
@Injectable()
export class AdminCatalogService {
  private readonly logger = new Logger(AdminCatalogService.name);

  constructor(private readonly prisma: PrismaService) {}

  async updateTemplate(
    id: string,
    input: UpdateTemplateInput,
    adminId: string,
  ): Promise<void> {
    const existing = await this.prisma.template.findUnique({
      where: { id },
      select: { id: true, slug: true },
    });
    if (!existing) {
      throw new NotFoundException({
        code: 'TEMPLATE_NOT_FOUND',
        message: 'Design not found',
      });
    }
    const { tags, ...rest } = input;
    await this.prisma.template.update({
      where: { id },
      data: {
        ...rest,
        ...(tags && { tags: [...new Set(tags)] }),
      },
    });
    this.logger.log(`Design ${existing.slug} updated`, {
      templateId: id,
      adminId,
      fields: Object.keys(input),
    });
  }
}

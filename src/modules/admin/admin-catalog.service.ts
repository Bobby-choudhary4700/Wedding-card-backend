import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AdminAuditService } from '../audit/admin-audit.service.js';
import { CatalogCacheService } from '../templates/catalog-cache.service.js';
import { discountedAmount, MIN_CHARGE_IN_PAISE } from '../templates/pricing.js';
import type { UpdateTemplateInput } from './admin.schemas.js';

const DISCOUNT_KEYS = [
  'discountPercent',
  'discountStartsAt',
  'discountEndsAt',
] as const;

function invalid(path: string, message: string) {
  return new BadRequestException({
    code: 'VALIDATION_ERROR',
    message: 'Request validation failed',
    details: [{ path, message }],
  });
}

/**
 * Catalog edits: name, description, category, tags, price, discount,
 * visibility, order and SEO text. Once a design exists these belong to the
 * admin, and `pnpm db:seed` no longer overwrites them (see syncTemplates).
 *
 * A new price or discount applies to checkouts started afterwards; orders
 * already created keep the amount they were created with.
 */
@Injectable()
export class AdminCatalogService {
  private readonly logger = new Logger(AdminCatalogService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AdminAuditService,
    private readonly catalogCache: CatalogCacheService,
  ) {}

  async updateTemplate(
    id: string,
    input: UpdateTemplateInput,
    adminId: string,
  ): Promise<void> {
    const existing = await this.prisma.template.findUnique({
      where: { id },
      select: {
        id: true,
        slug: true,
        priceInPaise: true,
        discountPercent: true,
        discountStartsAt: true,
        discountEndsAt: true,
      },
    });
    if (!existing) {
      throw new NotFoundException({
        code: 'TEMPLATE_NOT_FOUND',
        message: 'Design not found',
      });
    }

    const { tags, ...rest } = input;
    const data = { ...rest };
    // Switching the discount off clears its window too.
    if (input.discountPercent === null) {
      data.discountStartsAt = null;
      data.discountEndsAt = null;
    }
    const discount = this.checkDiscount(existing, data);
    const discountChanged = DISCOUNT_KEYS.some((k) => k in input);

    await this.prisma.$transaction(async (tx) => {
      await tx.template.update({
        where: { id },
        data: {
          ...data,
          ...(tags && { tags: [...new Set(tags)] }),
        },
      });
      await this.audit.record(
        {
          adminId,
          action: 'template.update',
          targetType: 'TEMPLATE',
          targetId: id,
          details: {
            slug: existing.slug,
            fields: Object.keys(input),
            ...(discountChanged && { discount }),
          },
        },
        tx,
      );
    });
    this.logger.log(`Design ${existing.slug} updated`, {
      templateId: id,
      adminId,
      fields: Object.keys(input),
    });
    await this.catalogCache.expire('template.update');
  }

  /**
   * Rules that span fields, checked against what will be saved: the window
   * ends after it starts (and not in the past), and the discounted price is
   * still at least ₹1. Returns the resulting discount, for the activity log.
   */
  private checkDiscount(
    existing: {
      priceInPaise: number;
      discountPercent: number | null;
      discountStartsAt: Date | null;
      discountEndsAt: Date | null;
    },
    data: Omit<UpdateTemplateInput, 'tags'>,
  ): {
    percent: number | null;
    startsAt: string | null;
    endsAt: string | null;
  } {
    const price = data.priceInPaise ?? existing.priceInPaise;
    const percent =
      data.discountPercent === undefined
        ? existing.discountPercent
        : data.discountPercent;
    const startsAt =
      data.discountStartsAt === undefined
        ? existing.discountStartsAt
        : data.discountStartsAt;
    const endsAt =
      data.discountEndsAt === undefined
        ? existing.discountEndsAt
        : data.discountEndsAt;

    if (percent === null && (startsAt || endsAt)) {
      throw invalid(
        'discountPercent',
        'Enter the discount, or clear the dates',
      );
    }
    if (startsAt && endsAt && endsAt <= startsAt) {
      throw invalid('discountEndsAt', 'The end must be after the start');
    }
    if (data.discountEndsAt && data.discountEndsAt <= new Date()) {
      throw invalid('discountEndsAt', 'The end must be in the future');
    }
    if (
      percent !== null &&
      discountedAmount(price, percent) < MIN_CHARGE_IN_PAISE
    ) {
      throw invalid(
        'discountPercent',
        'The price after the discount must be at least ₹1',
      );
    }
    return {
      percent,
      startsAt: startsAt?.toISOString() ?? null,
      endsAt: endsAt?.toISOString() ?? null,
    };
  }
}

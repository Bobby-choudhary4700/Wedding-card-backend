import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma, Template } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { effectivePrice } from './pricing.js';
import { TEMPLATE_CATEGORIES } from './template-categories.js';
import { TemplatePagesService } from './template-pages.service.js';
import type { TemplateSchema } from './template-schema.js';
import type { ListTemplatesQuery } from './templates.schemas.js';

/** What a design costs now (see pricing.ts): exactly what checkout charges. */
export interface Price {
  amountInPaise: number;
  currency: 'INR';
  /** Set while a discount is on. */
  discount: {
    /** The usual price, shown struck through. */
    listPriceInPaise: number;
    percent: number;
    /** ISO time the offer ends, or null if it runs until switched off. */
    endsAt: string | null;
  } | null;
}

/** Catalog card. Deliberately excludes the schema and sample data. */
export interface TemplateSummary {
  slug: string;
  name: string;
  description: string;
  category: string;
  tags: string[];
  price: Price;
  thumbnailUrl: string | null;
}

export interface TemplateDetail extends TemplateSummary {
  schema: TemplateSchema;
  defaultData: Record<string, unknown>;
  previewImageUrls: string[];
  seo: { title: string; description: string };
}

export interface Paginated<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface CategorySummary {
  slug: string;
  label: string;
  description: string;
  count: number;
}

const ORDER_BY: Record<
  ListTemplatesQuery['sort'],
  Prisma.TemplateOrderByWithRelationInput[]
> = {
  featured: [{ sortOrder: 'asc' }, { createdAt: 'desc' }],
  newest: [{ createdAt: 'desc' }],
  // Price sorts are finished in memory, on the price after discounts.
  'price-asc': [{ sortOrder: 'asc' }, { createdAt: 'desc' }],
  'price-desc': [{ sortOrder: 'asc' }, { createdAt: 'desc' }],
};

@Injectable()
export class TemplatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pages: TemplatePagesService,
  ) {}

  async list(query: ListTemplatesQuery): Promise<Paginated<TemplateSummary>> {
    const where: Prisma.TemplateWhereInput = {
      isActive: true,
      ...(query.category && { category: query.category }),
      ...(query.q && {
        OR: [
          { name: { contains: query.q, mode: 'insensitive' } },
          { description: { contains: query.q, mode: 'insensitive' } },
          { tags: { has: query.q.toLowerCase() } },
        ],
      }),
    };
    const skip = (query.page - 1) * query.pageSize;
    let total: number;
    let items: TemplateSummary[];
    if (query.sort === 'price-asc' || query.sort === 'price-desc') {
      // Discounts change the order, and the database doesn't know the price
      // after them. The catalog is a few dozen designs, so sort them all here.
      const rows = await this.prisma.template.findMany({
        where,
        orderBy: ORDER_BY[query.sort],
      });
      const direction = query.sort === 'price-asc' ? 1 : -1;
      const sorted = rows
        .map((t) => this.toSummary(t))
        .sort(
          (a, b) => direction * (a.price.amountInPaise - b.price.amountInPaise),
        ); // stable: equal prices keep the featured order
      total = sorted.length;
      items = sorted.slice(skip, skip + query.pageSize);
    } else {
      const [count, rows] = await this.prisma.$transaction([
        this.prisma.template.count({ where }),
        this.prisma.template.findMany({
          where,
          orderBy: ORDER_BY[query.sort],
          skip,
          take: query.pageSize,
        }),
      ]);
      total = count;
      items = rows.map((t) => this.toSummary(t));
    }
    return {
      items,
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
    };
  }

  /** Every known category, with how many active templates it has (including zero). */
  async categories(): Promise<CategorySummary[]> {
    const counts = await this.prisma.template.groupBy({
      by: ['category'],
      where: { isActive: true },
      _count: { _all: true },
    });
    const bySlug = new Map(counts.map((c) => [c.category, c._count._all]));
    return TEMPLATE_CATEGORIES.map((c) => ({
      ...c,
      count: bySlug.get(c.slug) ?? 0,
    }));
  }

  async getBySlug(slug: string): Promise<TemplateDetail> {
    const template = await this.prisma.template.findFirst({
      where: { slug, isActive: true },
    });
    if (!template) {
      throw new NotFoundException({
        code: 'TEMPLATE_NOT_FOUND',
        message: 'This design is no longer available',
      });
    }
    return this.toDetail(template);
  }

  private toSummary(t: Template): TemplateSummary {
    return {
      slug: t.slug,
      name: t.name,
      description: t.description,
      category: t.category,
      tags: t.tags,
      price: toPrice(t),
      thumbnailUrl: t.thumbnailKey
        ? this.pages.absoluteFileUrl(t.thumbnailKey)
        : null,
    };
  }

  private toDetail(t: Template): TemplateDetail {
    return {
      ...this.toSummary(t),
      // Stored only after validation (seed or admin upload), so the casts are safe.
      schema: t.schema as unknown as TemplateSchema,
      defaultData: t.defaultData as Record<string, unknown>,
      previewImageUrls: t.previewImageKeys.map((k) =>
        this.pages.absoluteFileUrl(k),
      ),
      seo: {
        title: t.seoTitle ?? `${t.name} wedding invitation`,
        description: t.seoDescription ?? t.description,
      },
    };
  }
}

/** The public price of a design right now. */
export function toPrice(t: Template, now: Date = new Date()): Price {
  const { amountInPaise, discount } = effectivePrice(t, now);
  return {
    amountInPaise,
    currency: 'INR',
    discount: discount && {
      listPriceInPaise: discount.listPriceInPaise,
      percent: discount.percent,
      endsAt: discount.endsAt?.toISOString() ?? null,
    },
  };
}

import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma, Template } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { StorageService } from '../storage/storage.service.js';
import { TEMPLATE_CATEGORIES } from './template-categories.js';
import type { TemplateSchema } from './template-schema.js';
import type { ListTemplatesQuery } from './templates.schemas.js';

export interface Price {
  amountInPaise: number;
  currency: 'INR';
}

/** Catalog card. Deliberately excludes the schema and sample data. */
export interface TemplateSummary {
  slug: string;
  componentKey: string;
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
  'price-asc': [{ priceInPaise: 'asc' }, { sortOrder: 'asc' }],
  'price-desc': [{ priceInPaise: 'desc' }, { sortOrder: 'asc' }],
};

@Injectable()
export class TemplatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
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
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.template.count({ where }),
      this.prisma.template.findMany({
        where,
        orderBy: ORDER_BY[query.sort],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
    ]);
    return {
      items: rows.map((t) => this.toSummary(t)),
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
      componentKey: t.componentKey,
      name: t.name,
      description: t.description,
      category: t.category,
      tags: t.tags,
      price: { amountInPaise: t.priceInPaise, currency: 'INR' },
      thumbnailUrl: this.storage.publicUrl(t.thumbnailKey),
    };
  }

  private toDetail(t: Template): TemplateDetail {
    return {
      ...this.toSummary(t),
      // Stored only after validation by the seed, so the casts are safe.
      schema: t.schema as unknown as TemplateSchema,
      defaultData: t.defaultData as Record<string, unknown>,
      previewImageUrls: t.previewImageKeys
        .map((k) => this.storage.publicUrl(k))
        .filter((u): u is string => u !== null),
      seo: {
        title: t.seoTitle ?? `${t.name} wedding invitation`,
        description: t.seoDescription ?? t.description,
      },
    };
  }
}

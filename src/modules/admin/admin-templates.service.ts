import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AdminAuditService } from '../audit/admin-audit.service.js';
import { MediaService } from '../media/media.service.js';
import {
  TemplateAssetsService,
  type TemplateAssetInfo,
} from '../templates/template-assets.service.js';
import {
  analyzeTemplate,
  type CompiledTemplate,
} from '../templates/template-html.js';
import { CatalogCacheService } from '../templates/catalog-cache.service.js';
import { discountView, type DiscountView } from '../templates/pricing.js';
import type { TemplateManifest } from '../templates/template-manifest.js';
import { TemplatePagesService } from '../templates/template-pages.service.js';
import { schemaToZod } from '../templates/template-schema.js';
import type { CreateTemplateInput } from './admin.schemas.js';

/** What the dashboard shows after checking a page (nothing is saved). */
export interface TemplateCheckResult {
  ok: boolean;
  problems: string[];
  warnings: string[];
  manifest: {
    name: string | null;
    description: string | null;
    category: string | null;
    tags: string[];
    priceInPaise: number | null;
    sections: {
      label: string;
      fields: { key: string; label: string; type: string; required: boolean }[];
    }[];
  } | null;
  assetNames: string[];
}

export interface AdminTemplateDetail extends DiscountView {
  id: string;
  slug: string;
  name: string;
  description: string;
  category: string;
  tags: string[];
  priceInPaise: number;
  isActive: boolean;
  sortOrder: number;
  seoTitle: string | null;
  seoDescription: string | null;
  thumbnailUrl: string | null;
  html: string;
  assets: TemplateAssetInfo[];
  /** Asset names the HTML uses that aren't uploaded. */
  missingAssets: string[];
  paidOrders: number;
  invitations: number;
  createdAt: string;
  updatedAt: string;
}

/** How many incompatible invitations to list when a new version is refused. */
const MAX_LISTED = 20;

/**
 * Adding, replacing and removing designs from the dashboard. Every page is
 * checked with the same rules as the seed (analyzeTemplate) before it's
 * stored, and a new version can't break invitations customers already have.
 */
@Injectable()
export class AdminTemplatesService {
  private readonly logger = new Logger(AdminTemplatesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaService,
    private readonly pages: TemplatePagesService,
    private readonly assets: TemplateAssetsService,
    private readonly audit: AdminAuditService,
    private readonly catalogCache: CatalogCacheService,
  ) {}

  async check(html: string, templateId?: string): Promise<TemplateCheckResult> {
    const known = templateId ? await this.assetNames(templateId) : [];
    const result = await analyzeTemplate(html, known);
    if (!result.ok) {
      return {
        ok: false,
        problems: result.problems,
        warnings: [],
        manifest: null,
        assetNames: [],
      };
    }
    return {
      ok: true,
      problems: [],
      warnings: result.warnings,
      manifest: summarize(result.compiled.manifest),
      assetNames: result.compiled.assetNames,
    };
  }

  preview(
    html: string,
    templateId?: string,
    data?: Record<string, unknown>,
  ): Promise<{ html: string; warnings: string[] }> {
    return this.pages.renderDraft(html, { templateId, data });
  }

  async detail(id: string): Promise<AdminTemplateDetail> {
    const t = await this.prisma.template.findUnique({
      where: { id },
      include: { _count: { select: { invitations: true } } },
    });
    if (!t) throw notFound();
    const [assets, paidOrders, compiled] = await Promise.all([
      this.assets.list(id),
      this.prisma.order.count({ where: { templateId: id, status: 'PAID' } }),
      this.pages.compiled(t).catch(() => null),
    ]);
    const uploaded = new Set(assets.map((a) => a.name));
    return {
      id: t.id,
      slug: t.slug,
      name: t.name,
      description: t.description,
      category: t.category,
      tags: t.tags,
      priceInPaise: t.priceInPaise,
      ...discountView(t),
      isActive: t.isActive,
      sortOrder: t.sortOrder,
      seoTitle: t.seoTitle,
      seoDescription: t.seoDescription,
      thumbnailUrl: t.thumbnailKey
        ? this.pages.absoluteFileUrl(t.thumbnailKey)
        : null,
      html: t.html,
      assets,
      missingAssets: (compiled?.assetNames ?? []).filter(
        (n) => !uploaded.has(n),
      ),
      paidOrders,
      invitations: t._count.invitations,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
    };
  }

  /** Creates a hidden design; it goes live when the admin makes it visible. */
  async create(
    input: CreateTemplateInput,
    adminId: string,
  ): Promise<{ id: string; slug: string }> {
    const compiled = await this.compileOrThrow(input.html);
    const m = compiled.manifest;
    try {
      const template = await this.prisma.$transaction(async (tx) => {
        const created = await tx.template.create({
          data: {
            slug: input.slug,
            name: input.name,
            description: input.description,
            category: input.category,
            tags: [...new Set(input.tags)],
            priceInPaise: input.priceInPaise,
            isActive: false,
            sortOrder: m.sortOrder ?? 0,
            seoTitle: m.seoTitle ?? null,
            seoDescription: m.seoDescription ?? null,
            ...fromSource(input.html, m),
          },
          select: { id: true, slug: true },
        });
        await this.audit.record(
          {
            adminId,
            action: 'template.create',
            targetType: 'TEMPLATE',
            targetId: created.id,
            details: { slug: created.slug },
          },
          tx,
        );
        return created;
      });
      this.logger.log(`Design ${template.slug} created`, {
        templateId: template.id,
        adminId,
      });
      return template;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException({
          code: 'TEMPLATE_SLUG_TAKEN',
          message: 'Another design already uses this slug',
          details: [{ path: 'slug', message: 'This slug is taken' }],
        });
      }
      throw error;
    }
  }

  /**
   * Replaces a design's page. Refused (409) if any existing invitation would
   * stop validating with the new fields: drafts in draft mode, published
   * invitations in publish mode, exactly as their next save would.
   */
  async replaceHtml(id: string, html: string, adminId: string): Promise<void> {
    const existing = await this.prisma.template.findUnique({
      where: { id },
      select: { id: true, slug: true },
    });
    if (!existing) throw notFound();
    const compiled = await this.compileOrThrow(html);
    const schema = compiled.manifest.schema;

    const invitations = await this.prisma.invitation.findMany({
      where: { templateId: id },
      select: { slug: true, status: true, data: true },
    });
    const draft = schemaToZod(schema, 'draft');
    const publish = schemaToZod(schema, 'publish');
    const broken: { path: string; message: string }[] = [];
    let brokenCount = 0;
    for (const inv of invitations) {
      const result = (inv.status === 'PUBLISHED' ? publish : draft).safeParse(
        inv.data,
      );
      if (result.success) continue;
      brokenCount++;
      if (broken.length < MAX_LISTED) {
        const issue = result.error.issues[0];
        broken.push({
          path: inv.slug,
          message: `${inv.status === 'PUBLISHED' ? 'published' : 'draft'}: ${issue.path.join('.') || '(root)'}: ${issue.message}`,
        });
      }
    }
    if (brokenCount > 0) {
      throw new ConflictException({
        code: 'TEMPLATE_INCOMPATIBLE',
        message: `${brokenCount} existing invitation${brokenCount === 1 ? '' : 's'} would no longer be valid with this version. Keep field keys and types, and don't make filled-in fields required.`,
        details: broken,
      });
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.template.update({
        where: { id },
        data: fromSource(html, compiled.manifest),
      });
      await this.audit.record(
        {
          adminId,
          action: 'template.replace_html',
          targetType: 'TEMPLATE',
          targetId: id,
          details: { slug: existing.slug, invitations: invitations.length },
        },
        tx,
      );
    });
    this.logger.log(`Design ${existing.slug} HTML replaced`, {
      templateId: id,
      adminId,
      invitations: invitations.length,
    });
    await this.catalogCache.expire('template.replace_html');
  }

  /** Deletes a design nobody has ordered (a mistake, or a test). */
  async remove(id: string, adminId: string): Promise<void> {
    const t = await this.prisma.template.findUnique({
      where: { id },
      select: {
        slug: true,
        _count: { select: { orders: true } },
        assets: { select: { key: true } },
      },
    });
    if (!t) throw notFound();
    if (t._count.orders > 0) {
      throw new ConflictException({
        code: 'TEMPLATE_HAS_ORDERS',
        message:
          'This design has orders, so it can only be hidden, not deleted',
      });
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.template.delete({ where: { id } });
      await this.audit.record(
        {
          adminId,
          action: 'template.delete',
          targetType: 'TEMPLATE',
          targetId: id,
          details: { slug: t.slug },
        },
        tx,
      );
    });
    await this.media.deleteFiles(t.assets.map((a) => a.key));
    this.logger.log(`Design ${t.slug} deleted`, { templateId: id, adminId });
    await this.catalogCache.expire('template.delete');
  }

  private async compileOrThrow(html: string): Promise<CompiledTemplate> {
    const result = await analyzeTemplate(html);
    if (!result.ok) {
      throw new BadRequestException({
        code: 'TEMPLATE_INVALID',
        message: 'The design has problems',
        details: result.problems.map((message) => ({ path: 'html', message })),
      });
    }
    return result.compiled;
  }

  private async assetNames(templateId: string): Promise<string[]> {
    const rows = await this.prisma.templateAsset.findMany({
      where: { templateId },
      select: { name: true },
    });
    return rows.map((r) => r.name);
  }
}

/** The stored columns that come from the page source. */
function fromSource(html: string, m: TemplateManifest) {
  return {
    html,
    schema: m.schema as Prisma.InputJsonValue,
    schemaVersion: m.schema.version,
    defaultData: m.defaultData as Prisma.InputJsonValue,
    share: m.share ?? Prisma.DbNull,
  };
}

function summarize(m: TemplateManifest): TemplateCheckResult['manifest'] {
  return {
    name: m.name ?? null,
    description: m.description ?? null,
    category: m.category ?? null,
    tags: m.tags ?? [],
    priceInPaise: m.priceInPaise ?? null,
    sections: m.schema.sections.map((s) => ({
      label: s.label,
      fields: s.fields.map((f) => ({
        key: f.key,
        label: f.label,
        type: f.type,
        required: f.required === true,
      })),
    })),
  };
}

function notFound() {
  return new NotFoundException({
    code: 'TEMPLATE_NOT_FOUND',
    message: 'Design not found',
  });
}

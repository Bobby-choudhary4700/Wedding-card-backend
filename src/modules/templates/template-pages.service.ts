import {
  BadRequestException,
  GoneException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.schema.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { MediaService } from '../media/media.service.js';
import {
  analyzeTemplate,
  buildCsp,
  fillPattern,
  renderPage,
  type CompiledTemplate,
  type RenderMode,
} from './template-html.js';
import type { TemplateShare } from './template-manifest.js';

/** A rendered page and the CSP header to serve it with. */
export interface RenderedPage {
  html: string;
  /** Header CSP: sandboxed. */
  csp: string;
}

interface TemplateSource {
  id: string;
  html: string;
  updatedAt: Date;
}

const CACHE_SIZE = 50;

/**
 * Renders designs into full pages: the catalog sample, the editor preview
 * and published invitations. Parsed designs are cached in memory by id and
 * version, since every guest visit renders one.
 */
@Injectable()
export class TemplatePagesService {
  private readonly cache = new Map<string, CompiledTemplate>();
  private readonly frontendOrigin: string;
  private readonly inviteHost: string;
  private readonly protocol: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaService,
    config: ConfigService<Env, true>,
  ) {
    const frontend = new URL(config.get('FRONTEND_URL', { infer: true }));
    this.frontendOrigin = frontend.origin;
    this.protocol = frontend.protocol;
    this.inviteHost =
      config.get('INVITE_HOST', { infer: true }) ??
      frontend.host.replace(/^www\./, '');
  }

  /** https://<slug>.<invite host>/ */
  inviteUrl(slug: string): string {
    return `${this.protocol}//${slug}.${this.inviteHost}/`;
  }

  // ── The three kinds of page ────────────────────────────────────────

  /** A design with its sample content, for the catalog's live preview. */
  async renderSample(slug: string): Promise<RenderedPage> {
    const template = await this.prisma.template.findFirst({
      where: { slug, isActive: true },
      select: { id: true, html: true, updatedAt: true, defaultData: true },
    });
    if (!template) {
      throw new NotFoundException({
        code: 'TEMPLATE_NOT_FOUND',
        message: 'This design is no longer available',
      });
    }
    const html = await this.render(
      template,
      template.defaultData as Record<string, unknown>,
      'sample',
    );
    // Shown in an iframe on the design page.
    return { html, csp: this.headerCsp([this.frontendOrigin]) };
  }

  /** A published invitation, for guests. */
  async renderLive(slug: string): Promise<RenderedPage> {
    const row = await this.prisma.invitation.findFirst({
      where: { slug, status: 'PUBLISHED' },
      select: {
        slug: true,
        data: true,
        allowIndex: true,
        publishedAt: true,
        disabledAt: true,
        template: {
          select: { id: true, html: true, updatedAt: true, share: true },
        },
      },
    });
    if (!row?.publishedAt) {
      throw new NotFoundException({
        code: 'INVITATION_NOT_FOUND',
        message: 'This invitation does not exist or is not published',
      });
    }
    // Taken offline by the site team: guests get a "not available" page.
    if (row.disabledAt) {
      throw new GoneException({
        code: 'INVITATION_DISABLED',
        message: 'This invitation has been taken offline',
      });
    }
    const data = row.data as Record<string, unknown>;
    const share = (row.template.share as TemplateShare | null) ?? null;
    const html = await this.render(row.template, data, 'live', {
      title: fillPattern(share?.title, data) || "You're invited",
      description:
        fillPattern(share?.description, data) ||
        'Open the invitation for all the details.',
      url: this.inviteUrl(row.slug),
      imageUrl: `${this.frontendOrigin}/invite-og/${row.slug}`,
      allowIndex: row.allowIndex,
      footer: { text: 'Make your own invitation', href: this.frontendOrigin },
    });
    return { html, csp: this.headerCsp([]) };
  }

  /**
   * The editor's live preview of unsaved content. The caller has already
   * checked the invitation belongs to the user. It's shown in a sandboxed
   * srcdoc iframe, so only the <meta> CSP applies.
   */
  async renderPreview(
    template: TemplateSource,
    data: Record<string, unknown>,
  ): Promise<string> {
    return this.render(template, data, 'preview');
  }

  /**
   * Admin preview of a page that may not be saved yet. `templateId` gives
   * it that design's assets. Problems come back as a 400.
   */
  async renderDraft(
    source: string,
    options: { templateId?: string; data?: Record<string, unknown> },
  ): Promise<{ html: string; warnings: string[] }> {
    const assets = options.templateId
      ? await this.assetUrls(options.templateId)
      : {};
    const result = await analyzeTemplate(source, Object.keys(assets));
    if (!result.ok) {
      throw new BadRequestException({
        code: 'TEMPLATE_INVALID',
        message: 'The design has problems',
        details: result.problems.map((message) => ({ path: 'html', message })),
      });
    }
    const html = await renderPage(
      result.compiled,
      options.data ?? result.compiled.manifest.defaultData,
      this.pageOptions('preview', assets),
    );
    return { html, warnings: result.warnings };
  }

  // ── Internals ──────────────────────────────────────────────────────

  private async render(
    template: TemplateSource,
    data: Record<string, unknown>,
    mode: RenderMode,
    live?: Parameters<typeof renderPage>[2]['live'],
  ): Promise<string> {
    const [compiled, assets] = await Promise.all([
      this.compiled(template),
      this.assetUrls(template.id),
    ]);
    return renderPage(compiled, data, {
      ...this.pageOptions(mode, assets),
      live,
    });
  }

  private pageOptions(mode: RenderMode, assets: Record<string, string>) {
    return {
      mode,
      assets,
      absolutize: (url: string) => `${this.frontendOrigin}${url}`,
      cspMeta: buildCsp(this.sourceOrigins(), { sandbox: false }),
    };
  }

  /** The stored design, parsed. Saved designs were checked on save. */
  async compiled(template: TemplateSource): Promise<CompiledTemplate> {
    const key = `${template.id}:${template.updatedAt.getTime()}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    const result = await analyzeTemplate(template.html);
    if (!result.ok) {
      // Only possible if the rules got stricter after the design was saved.
      throw new Error(
        `Stored design ${template.id} no longer passes its checks: ${result.problems[0]}`,
      );
    }
    for (const k of this.cache.keys()) {
      if (k.startsWith(`${template.id}:`)) this.cache.delete(k);
    }
    if (this.cache.size >= CACHE_SIZE) {
      this.cache.delete(this.cache.keys().next().value as string);
    }
    this.cache.set(key, result.compiled);
    return result.compiled;
  }

  /** Asset name → absolute URL, for one design. */
  async assetUrls(templateId: string): Promise<Record<string, string>> {
    const assets = await this.prisma.templateAsset.findMany({
      where: { templateId },
      select: { name: true, key: true },
    });
    return Object.fromEntries(
      assets.map((a) => [a.name, this.absoluteFileUrl(a.key)]),
    );
  }

  /** A stored file's URL, absolute even in development (served by the site). */
  absoluteFileUrl(key: string): string {
    const url = this.media.publicUrl(key);
    return url.startsWith('/') ? `${this.frontendOrigin}${url}` : url;
  }

  /** Where assets and customer photos load from. */
  private sourceOrigins(): string[] {
    if (this.media.storageMode === 'r2') {
      const sample = this.media.publicUrl('x');
      return sample ? [new URL(sample).origin] : [];
    }
    return [this.frontendOrigin];
  }

  private headerCsp(frameAncestors: string[]): string {
    return buildCsp(this.sourceOrigins(), { sandbox: true, frameAncestors });
  }
}

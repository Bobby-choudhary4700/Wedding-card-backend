import { Controller, Get, Header, Param, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../auth/decorators/auth.decorators.js';
import {
  listTemplatesQuerySchema,
  templateSlugParamSchema,
  type ListTemplatesQuery,
} from './templates.schemas.js';
import { TemplatePagesService } from './template-pages.service.js';
import {
  TemplatesService,
  type CategorySummary,
  type Paginated,
  type TemplateDetail,
  type TemplateSummary,
} from './templates.service.js';

/** The public catalog. Read-only; admins change designs under /admin/templates. */
@Public()
@Controller('templates')
export class TemplatesController {
  constructor(
    private readonly templates: TemplatesService,
    private readonly pages: TemplatePagesService,
  ) {}

  @Get()
  @Header('Cache-Control', 'public, max-age=60, stale-while-revalidate=300')
  list(
    @Query({ schema: listTemplatesQuerySchema }) query: ListTemplatesQuery,
  ): Promise<Paginated<TemplateSummary>> {
    return this.templates.list(query);
  }

  // Declared before :slug so "categories" isn't treated as a template slug.
  @Get('categories')
  @Header('Cache-Control', 'public, max-age=300, stale-while-revalidate=3600')
  categories(): Promise<CategorySummary[]> {
    return this.templates.categories();
  }

  @Get(':slug')
  @Header('Cache-Control', 'public, max-age=60, stale-while-revalidate=300')
  get(
    @Param('slug', { schema: templateSlugParamSchema }) slug: string,
  ): Promise<TemplateDetail> {
    return this.templates.getBySlug(slug);
  }

  /**
   * The design with its sample content, as a full HTML page. The catalog
   * shows it in an iframe; its CSP sandboxes it, so its scripts can't reach
   * the site even though it's served from the site's origin (via /api).
   */
  @Get(':slug/page')
  async page(
    @Param('slug', { schema: templateSlugParamSchema }) slug: string,
    @Res() res: Response,
  ): Promise<void> {
    const { html, csp } = await this.pages.renderSample(slug);
    sendPage(res, html, csp, 'public, max-age=60, stale-while-revalidate=300');
  }
}

/** Sends a rendered design with its CSP (replacing the API's default one). */
export function sendPage(
  res: Response,
  html: string,
  csp: string,
  cacheControl: string,
): void {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Security-Policy', csp);
  res.setHeader('Cache-Control', cacheControl);
  res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
  res.removeHeader('X-Frame-Options');
  res.send(html);
}

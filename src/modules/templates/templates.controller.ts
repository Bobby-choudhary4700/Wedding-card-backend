import { Controller, Get, Header, Param, Query } from '@nestjs/common';
import { Public } from '../auth/decorators/auth.decorators.js';
import {
  listTemplatesQuerySchema,
  templateSlugParamSchema,
  type ListTemplatesQuery,
} from './templates.schemas.js';
import {
  TemplatesService,
  type CategorySummary,
  type Paginated,
  type TemplateDetail,
  type TemplateSummary,
} from './templates.service.js';

/** The public catalog. Read-only; the admin side arrives in Phase 8. */
@Public()
@Controller('templates')
export class TemplatesController {
  constructor(private readonly templates: TemplatesService) {}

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
}

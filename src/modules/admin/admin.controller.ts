import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { Throttle } from '@nestjs/throttler';
import type { AuthUser } from '../auth/auth.types.js';
import { CurrentUser, Roles } from '../auth/decorators/auth.decorators.js';
import { OrdersService, type OrderSummary } from '../orders/orders.service.js';
import {
  TemplateAssetsService,
  type TemplateAssetInfo,
} from '../templates/template-assets.service.js';
import { TEMPLATE_CATEGORIES } from '../templates/template-categories.js';
import type { Paginated } from '../templates/templates.service.js';
import { AdminAccountsService } from './admin-accounts.service.js';
import { AdminCatalogService } from './admin-catalog.service.js';
import {
  AdminTemplatesService,
  type AdminTemplateDetail,
  type TemplateCheckResult,
} from './admin-templates.service.js';
import {
  AdminQueriesService,
  type AdminOrderRow,
  type AdminStats,
  type AdminTemplateRow,
  type AdminUserDetail,
  type AdminUserRow,
} from './admin-queries.service.js';
import {
  adminIdParamSchema,
  assetNameParamSchema,
  checkTemplateSchema,
  createTemplateSchema,
  previewTemplateSchema,
  replaceTemplateHtmlSchema,
  listOrdersQuerySchema,
  listUsersQuerySchema,
  updateTemplateSchema,
  type CheckTemplateInput,
  type CreateTemplateInput,
  type PreviewTemplateInput,
  type ListOrdersQuery,
  type ListUsersQuery,
  type UpdateTemplateInput,
} from './admin.schemas.js';

/**
 * The admin dashboard's API. Every route needs the ADMIN role (checked
 * against the access token, so a role change applies from the next sign-in).
 * Responses carry personal data, so they're never cached.
 */
@Roles('ADMIN')
@Controller('admin')
export class AdminController {
  constructor(
    private readonly queries: AdminQueriesService,
    private readonly catalog: AdminCatalogService,
    private readonly accounts: AdminAccountsService,
    private readonly orders: OrdersService,
    private readonly templates: AdminTemplatesService,
    private readonly assets: TemplateAssetsService,
  ) {}

  @Get('stats')
  @Header('Cache-Control', 'no-store')
  stats(): Promise<AdminStats> {
    return this.queries.stats();
  }

  // ── Orders ─────────────────────────────────────────────────────────

  @Get('orders')
  @Header('Cache-Control', 'no-store')
  listOrders(
    @Query({ schema: listOrdersQuerySchema }) query: ListOrdersQuery,
  ): Promise<Paginated<AdminOrderRow>> {
    return this.queries.listOrders(query);
  }

  @Get('orders/:id')
  @Header('Cache-Control', 'no-store')
  getOrder(
    @Param('id', { schema: adminIdParamSchema }) id: string,
  ): Promise<AdminOrderRow> {
    return this.queries.getOrder(id);
  }

  /** Full refund through Razorpay; deletes the invitation. Safe to repeat. */
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('orders/:id/refund')
  @HttpCode(HttpStatus.OK)
  refund(
    @CurrentUser() admin: AuthUser,
    @Param('id', { schema: adminIdParamSchema }) id: string,
  ): Promise<OrderSummary> {
    return this.orders.refund(id, admin.id);
  }

  // ── Users ──────────────────────────────────────────────────────────

  @Get('users')
  @Header('Cache-Control', 'no-store')
  listUsers(
    @Query({ schema: listUsersQuerySchema }) query: ListUsersQuery,
  ): Promise<Paginated<AdminUserRow>> {
    return this.queries.listUsers(query);
  }

  @Get('users/:id')
  @Header('Cache-Control', 'no-store')
  getUser(
    @Param('id', { schema: adminIdParamSchema }) id: string,
  ): Promise<AdminUserDetail> {
    return this.queries.getUser(id);
  }

  /** Deletes the account's personal data and anonymises it (orders are kept). */
  @Delete('users/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteUser(
    @CurrentUser() admin: AuthUser,
    @Param('id', { schema: adminIdParamSchema }) id: string,
  ): Promise<void> {
    return this.accounts.deleteAccount(id, admin.id);
  }

  // ── Designs ────────────────────────────────────────────────────────

  @Get('templates')
  @Header('Cache-Control', 'no-store')
  async listTemplates(): Promise<{
    items: AdminTemplateRow[];
    categories: { slug: string; label: string }[];
  }> {
    return {
      items: await this.queries.listTemplates(),
      categories: TEMPLATE_CATEGORIES.map(({ slug, label }) => ({
        slug,
        label,
      })),
    };
  }

  @Patch('templates/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  updateTemplate(
    @CurrentUser() admin: AuthUser,
    @Param('id', { schema: adminIdParamSchema }) id: string,
    @Body({ schema: updateTemplateSchema }) body: UpdateTemplateInput,
  ): Promise<void> {
    return this.catalog.updateTemplate(id, body, admin.id);
  }

  /** Checks a page without saving anything: problems, warnings and the fields found. */
  @Post('templates/check')
  @HttpCode(HttpStatus.OK)
  checkTemplate(
    @Body({ schema: checkTemplateSchema }) body: CheckTemplateInput,
  ): Promise<TemplateCheckResult> {
    return this.templates.check(body.html, body.templateId);
  }

  /** Renders a page (saved or not) for the dashboard's preview iframe. */
  @Post('templates/preview')
  @HttpCode(HttpStatus.OK)
  previewTemplate(
    @Body({ schema: previewTemplateSchema }) body: PreviewTemplateInput,
  ): Promise<{ html: string; warnings: string[] }> {
    return this.templates.preview(body.html, body.templateId, body.data);
  }

  @Post('templates')
  createTemplate(
    @CurrentUser() admin: AuthUser,
    @Body({ schema: createTemplateSchema }) body: CreateTemplateInput,
  ): Promise<{ id: string; slug: string }> {
    return this.templates.create(body, admin.id);
  }

  @Get('templates/:id')
  @Header('Cache-Control', 'no-store')
  getTemplate(
    @Param('id', { schema: adminIdParamSchema }) id: string,
  ): Promise<AdminTemplateDetail> {
    return this.templates.detail(id);
  }

  @Put('templates/:id/html')
  @HttpCode(HttpStatus.NO_CONTENT)
  replaceTemplateHtml(
    @CurrentUser() admin: AuthUser,
    @Param('id', { schema: adminIdParamSchema }) id: string,
    @Body({ schema: replaceTemplateHtmlSchema }) body: { html: string },
  ): Promise<void> {
    return this.templates.replaceHtml(id, body.html, admin.id);
  }

  /** Only for designs without orders; others can be hidden. */
  @Delete('templates/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteTemplate(
    @CurrentUser() admin: AuthUser,
    @Param('id', { schema: adminIdParamSchema }) id: string,
  ): Promise<void> {
    return this.templates.remove(id, admin.id);
  }

  /** Uploads (or replaces) one asset. The request body is the file itself. */
  @Put('templates/:id/assets/:name')
  uploadAsset(
    @CurrentUser() admin: AuthUser,
    @Param('id', { schema: adminIdParamSchema }) id: string,
    @Param('name', { schema: assetNameParamSchema }) name: string,
    @Req() req: Request,
  ): Promise<TemplateAssetInfo> {
    return this.assets.put(id, name, req, admin.id);
  }

  @Delete('templates/:id/assets/:name')
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteAsset(
    @CurrentUser() admin: AuthUser,
    @Param('id', { schema: adminIdParamSchema }) id: string,
    @Param('name', { schema: assetNameParamSchema }) name: string,
  ): Promise<void> {
    return this.assets.remove(id, name, admin.id);
  }
}

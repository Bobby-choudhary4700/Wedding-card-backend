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
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { csvRow } from '../../common/csv.js';
import {
  AdminAuditService,
  type AdminActionRow,
} from '../audit/admin-audit.service.js';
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
  AdminInvitationsService,
  type AdminInvitationDetail,
  type AdminInvitationList,
} from './admin-invitations.service.js';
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
  type AdminUserList,
} from './admin-queries.service.js';
import {
  activityQuerySchema,
  adminIdParamSchema,
  changeRoleSchema,
  disableInvitationSchema,
  exportUsersQuerySchema,
  listInvitationsQuerySchema,
  suspendUserSchema,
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
  type ActivityQuery,
  type ExportUsersQuery,
  type ListInvitationsQuery,
  type ListUsersQuery,
  type SuspendUserInput,
  type UpdateTemplateInput,
} from './admin.schemas.js';

/**
 * The admin dashboard's API. Every route needs the ADMIN role (the guard
 * reads the current role from the database, so a role change applies within
 * 30 seconds). Responses carry personal data, so they're never cached. Every
 * change writes an AdminAction (the Activity tab).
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
    private readonly audit: AdminAuditService,
    private readonly invitations: AdminInvitationsService,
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

  // ── Activity log ───────────────────────────────────────────────────

  @Get('activity')
  @Header('Cache-Control', 'no-store')
  activity(
    @Query({ schema: activityQuerySchema }) query: ActivityQuery,
  ): Promise<Paginated<AdminActionRow>> {
    return this.audit.list(query);
  }

  // ── Users ──────────────────────────────────────────────────────────

  @Get('users')
  @Header('Cache-Control', 'no-store')
  listUsers(
    @Query({ schema: listUsersQuerySchema }) query: ListUsersQuery,
  ): Promise<AdminUserList> {
    return this.queries.listUsers(query);
  }

  /**
   * Every customer matching the list's filters, as a CSV file (streamed in
   * batches). Logged first: exporting personal data is an admin action too.
   */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Get('users/export.csv')
  async exportUsers(
    @CurrentUser() admin: AuthUser,
    @Query({ schema: exportUsersQuerySchema }) query: ExportUsersQuery,
    @Res() res: Response,
  ): Promise<void> {
    await this.audit.record({
      adminId: admin.id,
      action: 'user.export_csv',
      targetType: 'USER_LIST',
      targetId: 'all',
      // Whether there was a search, not the search itself (it may be an email).
      details: { status: query.status, sort: query.sort, search: !!query.q },
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="customers-${istDate(new Date())}.csv"`,
    );
    // The byte-order mark makes Excel read the file as UTF-8.
    res.write(
      '\uFEFF' +
        csvRow([
          'Email',
          'Name',
          'Phone',
          'Status',
          'Role',
          'Email confirmed',
          'Joined (IST)',
          'Last seen (IST)',
          'Paid orders',
          'Spent (INR)',
          'Live invitations',
          'Invitations',
        ]),
    );
    for await (const batch of this.queries.exportUsers(query)) {
      for (const u of batch) {
        res.write(
          csvRow([
            u.email,
            u.name,
            u.phone,
            u.status,
            u.role,
            u.emailVerified ? 'yes' : 'no',
            istDateTime(u.createdAt),
            u.lastSeenAt ? istDateTime(u.lastSeenAt) : null,
            u.paidOrders,
            (u.spentInPaise / 100).toFixed(2),
            u.liveInvitations,
            u.invitations,
          ]),
        );
      }
    }
    res.end();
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

  /** Signs them out everywhere and blocks sign-in; emails them the reason. */
  @Post('users/:id/suspend')
  @HttpCode(HttpStatus.NO_CONTENT)
  suspendUser(
    @CurrentUser() admin: AuthUser,
    @Param('id', { schema: adminIdParamSchema }) id: string,
    @Body({ schema: suspendUserSchema }) body: SuspendUserInput,
  ): Promise<void> {
    return this.accounts.suspend(
      id,
      body.reason,
      admin.id,
      body.takeLinksOffline,
    );
  }

  @Post('users/:id/reactivate')
  @HttpCode(HttpStatus.NO_CONTENT)
  reactivateUser(
    @CurrentUser() admin: AuthUser,
    @Param('id', { schema: adminIdParamSchema }) id: string,
  ): Promise<void> {
    return this.accounts.reactivate(id, admin.id);
  }

  @Post('users/:id/sign-out-everywhere')
  @HttpCode(HttpStatus.OK)
  signOutUserEverywhere(
    @CurrentUser() admin: AuthUser,
    @Param('id', { schema: adminIdParamSchema }) id: string,
  ): Promise<{ count: number }> {
    return this.accounts.signOutEverywhere(id, admin.id);
  }

  /** Emails the customer a reset link; the admin never sees a password. */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('users/:id/password-reset')
  @HttpCode(HttpStatus.NO_CONTENT)
  sendUserPasswordReset(
    @CurrentUser() admin: AuthUser,
    @Param('id', { schema: adminIdParamSchema }) id: string,
  ): Promise<void> {
    return this.accounts.sendPasswordReset(id, admin.id);
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('users/:id/resend-verification')
  @HttpCode(HttpStatus.NO_CONTENT)
  resendUserVerification(
    @CurrentUser() admin: AuthUser,
    @Param('id', { schema: adminIdParamSchema }) id: string,
  ): Promise<void> {
    return this.accounts.resendVerification(id, admin.id);
  }

  @Patch('users/:id/role')
  @HttpCode(HttpStatus.NO_CONTENT)
  changeUserRole(
    @CurrentUser() admin: AuthUser,
    @Param('id', { schema: adminIdParamSchema }) id: string,
    @Body({ schema: changeRoleSchema }) body: { role: 'USER' | 'ADMIN' },
  ): Promise<void> {
    return this.accounts.changeRole(id, body.role, admin.id);
  }

  // ── Invitation links ───────────────────────────────────────────────

  @Get('invitations')
  @Header('Cache-Control', 'no-store')
  listInvitations(
    @Query({ schema: listInvitationsQuerySchema }) query: ListInvitationsQuery,
  ): Promise<AdminInvitationList> {
    return this.invitations.list(query);
  }

  @Get('invitations/:id')
  @Header('Cache-Control', 'no-store')
  getInvitation(
    @Param('id', { schema: adminIdParamSchema }) id: string,
  ): Promise<AdminInvitationDetail> {
    return this.invitations.get(id);
  }

  /** The page as last saved (any status), for a sandboxed srcdoc preview. */
  @Get('invitations/:id/preview')
  @Header('Cache-Control', 'no-store')
  previewInvitation(
    @Param('id', { schema: adminIdParamSchema }) id: string,
  ): Promise<{ html: string }> {
    return this.invitations.preview(id);
  }

  /** Guests then get a "not available" page (410); the owner is emailed the note. */
  @Post('invitations/:id/disable')
  @HttpCode(HttpStatus.NO_CONTENT)
  disableInvitation(
    @CurrentUser() admin: AuthUser,
    @Param('id', { schema: adminIdParamSchema }) id: string,
    @Body({ schema: disableInvitationSchema }) body: { note: string },
  ): Promise<void> {
    return this.invitations.disable(id, body.note, admin.id);
  }

  @Post('invitations/:id/enable')
  @HttpCode(HttpStatus.NO_CONTENT)
  enableInvitation(
    @CurrentUser() admin: AuthUser,
    @Param('id', { schema: adminIdParamSchema }) id: string,
  ): Promise<void> {
    return this.invitations.enable(id, admin.id);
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

const IST_OFFSET_MS = 330 * 60 * 1000;

/** "2026-12-10" in India time. */
function istDate(date: Date): string {
  return new Date(date.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** "2026-12-10 17:05" in India time, for spreadsheets. */
function istDateTime(iso: string): string {
  return new Date(new Date(iso).getTime() + IST_OFFSET_MS)
    .toISOString()
    .slice(0, 16)
    .replace('T', ' ');
}

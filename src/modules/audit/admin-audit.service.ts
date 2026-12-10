import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { Paginated } from '../templates/templates.service.js';

/** Every kind of change the log records. Add new ones here. */
export type AdminActionType =
  | 'order.refund'
  | 'user.delete'
  | 'user.suspend'
  | 'user.reactivate'
  | 'user.sign_out_everywhere'
  | 'user.password_reset_email'
  | 'user.verification_email'
  | 'user.role_change'
  | 'user.export_csv'
  | 'template.create'
  | 'template.update'
  | 'template.replace_html'
  | 'template.delete'
  | 'template.asset_upload'
  | 'template.asset_delete'
  | 'invitation.disable'
  | 'invitation.enable';

export type AdminTargetType =
  'USER' | 'ORDER' | 'TEMPLATE' | 'INVITATION' | 'USER_LIST';

export interface AdminActionEntry {
  adminId: string;
  action: AdminActionType;
  targetType: AdminTargetType;
  targetId: string;
  /** Facts about the change for the log. Never secrets or tokens. */
  details?: Prisma.InputJsonObject;
}

export interface AdminActionRow {
  id: string;
  action: AdminActionType;
  createdAt: string;
  admin: { id: string; name: string; email: string };
  target: {
    type: AdminTargetType;
    id: string;
    /** What the admin sees: a customer's name, a design's name, a receipt number… */
    label: string;
  };
  details: Record<string, unknown> | null;
}

export interface ActivityQuery {
  admin?: string;
  targetType?: AdminTargetType;
  targetId?: string;
  page: number;
  pageSize: number;
}

type Db = PrismaService | Prisma.TransactionClient;

/**
 * The admin activity log. Call record() with the transaction client of the
 * change it describes, so the change and its log entry commit together.
 */
@Injectable()
export class AdminAuditService {
  constructor(private readonly prisma: PrismaService) {}

  async record(entry: AdminActionEntry, db: Db = this.prisma): Promise<void> {
    await db.adminAction.create({
      data: {
        adminId: entry.adminId,
        action: entry.action,
        targetType: entry.targetType,
        targetId: entry.targetId,
        details: entry.details,
      },
    });
  }

  async list(query: ActivityQuery): Promise<Paginated<AdminActionRow>> {
    const where: Prisma.AdminActionWhereInput = {
      ...(query.admin && { adminId: query.admin }),
      ...(query.targetType && { targetType: query.targetType }),
      ...(query.targetId && { targetId: query.targetId }),
    };
    const [total, rows] = await Promise.all([
      this.prisma.adminAction.count({ where }),
      this.prisma.adminAction.findMany({
        where,
        include: { admin: { select: { id: true, name: true, email: true } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
    ]);
    const labels = await this.labels(rows);
    return {
      items: rows.map((r) => ({
        id: r.id,
        action: r.action as AdminActionType,
        createdAt: r.createdAt.toISOString(),
        admin: r.admin,
        target: {
          type: r.targetType as AdminTargetType,
          id: r.targetId,
          label:
            labels.get(`${r.targetType}:${r.targetId}`) ??
            fallbackLabel(r.targetType, r.details),
        },
        details: (r.details as Record<string, unknown> | null) ?? null,
      })),
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
    };
  }

  /** Current names of the targets on one page, in one query per type. */
  private async labels(
    rows: { targetType: string; targetId: string }[],
  ): Promise<Map<string, string>> {
    const ids = (type: AdminTargetType) => [
      ...new Set(
        rows.filter((r) => r.targetType === type).map((r) => r.targetId),
      ),
    ];
    const [users, orders, templates, invitations] = await Promise.all([
      this.prisma.user.findMany({
        where: { id: { in: ids('USER') } },
        select: { id: true, name: true, email: true, deletedAt: true },
      }),
      this.prisma.order.findMany({
        where: { id: { in: ids('ORDER') } },
        select: { id: true, receiptNumber: true },
      }),
      this.prisma.template.findMany({
        where: { id: { in: ids('TEMPLATE') } },
        select: { id: true, name: true },
      }),
      this.prisma.invitation.findMany({
        where: { id: { in: ids('INVITATION') } },
        select: { id: true, slug: true },
      }),
    ]);
    const map = new Map<string, string>();
    for (const u of users) {
      map.set(
        `USER:${u.id}`,
        u.deletedAt ? 'Deleted user' : `${u.name} (${u.email})`,
      );
    }
    for (const o of orders) {
      map.set(`ORDER:${o.id}`, o.receiptNumber ?? `Order ${o.id}`);
    }
    for (const t of templates) map.set(`TEMPLATE:${t.id}`, t.name);
    for (const i of invitations) map.set(`INVITATION:${i.id}`, i.slug);
    return map;
  }
}

/** For targets that no longer exist (a deleted design keeps its slug in details). */
function fallbackLabel(type: string, details: unknown): string {
  const slug =
    details && typeof details === 'object' && 'slug' in details
      ? String((details as { slug: unknown }).slug)
      : null;
  if (type === 'USER_LIST') return 'Customer list';
  if (type === 'TEMPLATE') return slug ? `${slug} (deleted)` : 'Deleted design';
  if (type === 'INVITATION') return 'Deleted invitation';
  return `${type.toLowerCase()} (deleted)`;
}

import { Injectable, NotFoundException } from '@nestjs/common';
import type {
  OrderStatus,
  Prisma,
  Role,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { discountView, type DiscountView } from '../templates/pricing.js';
import {
  AdminAuditService,
  type AdminActionRow,
} from '../audit/admin-audit.service.js';
import { describeDevice, maskIp } from '../auth/devices.js';
import type { Paginated } from '../templates/templates.service.js';
import {
  USER_FILTERS,
  type ExportUsersQuery,
  type ListOrdersQuery,
  type ListUsersQuery,
  type UserFilter,
} from './admin.schemas.js';

export interface AdminOrderRow {
  id: string;
  status: OrderStatus;
  amountInPaise: number;
  /** Set when a discount applied: the usual price and the percentage off. */
  listPriceInPaise: number | null;
  discountPercent: number | null;
  currency: string;
  createdAt: string;
  paidAt: string | null;
  refundedAt: string | null;
  razorpayOrderId: string;
  razorpayPaymentId: string | null;
  razorpayRefundId: string | null;
  user: { id: string; name: string; email: string; deleted: boolean };
  template: { id: string; slug: string; name: string };
  invitation: { id: string; slug: string; status: string } | null;
}

export type AdminUserStatus = 'active' | 'suspended' | 'deleted';

export interface AdminUserRow {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: Role;
  status: AdminUserStatus;
  emailVerified: boolean;
  signInMethods: ('password' | 'google')[];
  createdAt: string;
  deletedAt: string | null;
  lastSeenAt: string | null;
  paidOrders: number;
  /** Paid orders that weren't refunded. */
  spentInPaise: number;
  invitations: number;
  /** Published invitations (guests can open them). */
  liveInvitations: number;
}

export interface AdminUserList extends Paginated<AdminUserRow> {
  /** How many accounts each filter tab has, with the search applied. */
  counts: Record<UserFilter, number>;
}

export interface AdminUserDetail extends AdminUserRow {
  suspension: {
    at: string;
    reason: string | null;
    by: { id: string; name: string } | null;
  } | null;
  devices: {
    id: string;
    device: string;
    ip: string | null;
    lastUsedAt: string;
    createdAt: string;
  }[];
  orders: AdminOrderRow[];
  invitationList: {
    id: string;
    title: string;
    slug: string;
    status: string;
    updatedAt: string;
    /** Set while the site team has taken the link offline. */
    disabledAt: string | null;
  }[];
  /** The newest admin actions on this account. */
  activity: AdminActionRow[];
}

export interface AdminTemplateRow extends DiscountView {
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
  updatedAt: string;
  paidOrders: number;
}

export interface AdminStats {
  revenue: {
    /** Everything ever paid, including orders refunded since. */
    grossInPaise: number;
    refundedInPaise: number;
    netInPaise: number;
    paidOrders: number;
    refundedOrders: number;
  };
  /** One entry per day (India time), oldest first, including days without sales. */
  last30Days: { date: string; orders: number; grossInPaise: number }[];
  byTemplate: {
    templateId: string;
    slug: string;
    name: string;
    paidOrders: number;
    netInPaise: number;
  }[];
  customers: {
    total: number;
    newLast30Days: number;
    /** Signed in or used the site in the last 30 days. */
    activeLast30Days: number;
    /** Since the 1st of this month, India time. */
    newThisMonth: number;
    suspended: number;
  };
  invitations: {
    total: number;
    /** Published and not disabled: guests can open them. */
    live: number;
    /** Not published and not disabled. */
    drafts: number;
    /** Taken offline by the site team. */
    disabled: number;
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const IST_OFFSET_MS = 330 * 60 * 1000;

const orderInclude = {
  user: { select: { id: true, name: true, email: true, deletedAt: true } },
  template: { select: { id: true, slug: true, name: true } },
  invitation: { select: { id: true, slug: true, status: true } },
} satisfies Prisma.OrderInclude;

type OrderWithRelations = Prisma.OrderGetPayload<{
  include: typeof orderInclude;
}>;

/** Read-only queries for the admin dashboard. Changes go through the domain services. */
@Injectable()
export class AdminQueriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AdminAuditService,
  ) {}

  async listOrders(query: ListOrdersQuery): Promise<Paginated<AdminOrderRow>> {
    const statusFilter: Record<
      ListOrdersQuery['status'],
      OrderStatus[] | null
    > = {
      completed: ['PAID', 'REFUNDED'],
      paid: ['PAID'],
      refunded: ['REFUNDED'],
      abandoned: ['CREATED'],
      all: null,
    };
    const statuses = statusFilter[query.status];
    const where: Prisma.OrderWhereInput = {
      ...(statuses && { status: { in: statuses } }),
      ...(query.q && {
        OR: [
          { id: query.q },
          { razorpayOrderId: query.q },
          { razorpayPaymentId: query.q },
          { razorpayRefundId: query.q },
          { user: { email: { contains: query.q, mode: 'insensitive' } } },
          { user: { name: { contains: query.q, mode: 'insensitive' } } },
        ],
      }),
    };
    const [total, rows] = await Promise.all([
      this.prisma.order.count({ where }),
      this.prisma.order.findMany({
        where,
        include: orderInclude,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
    ]);
    return paginate(rows.map(toOrderRow), query, total);
  }

  async getOrder(id: string): Promise<AdminOrderRow> {
    const row = await this.prisma.order.findUnique({
      where: { id },
      include: orderInclude,
    });
    if (!row) {
      throw new NotFoundException({
        code: 'ORDER_NOT_FOUND',
        message: 'Order not found',
      });
    }
    return toOrderRow(row);
  }

  async listUsers(query: ListUsersQuery): Promise<AdminUserList> {
    const where = userWhere(query.status, query.q);
    const skip = (query.page - 1) * query.pageSize;
    const [total, counts, rows] = await Promise.all([
      this.prisma.user.count({ where }),
      this.userCounts(query.q),
      query.sort === 'spent'
        ? this.orderedUserIds(query).then((ids) =>
            this.userRowsById(ids.slice(skip, skip + query.pageSize)),
          )
        : this.prisma.user
            .findMany({
              where,
              include: userInclude,
              orderBy: userOrder(query.sort),
              skip,
              take: query.pageSize,
            })
            .then((users) => this.withTotals(users)),
    ]);
    return { ...paginate(rows, query, total), counts };
  }

  /**
   * Every matching customer, in batches, for the CSV export. Ids first (one
   * light query), then full rows batch by batch.
   */
  async *exportUsers(
    query: ExportUsersQuery,
    batchSize = 500,
  ): AsyncGenerator<AdminUserRow[]> {
    const ids = await this.orderedUserIds(query);
    for (let i = 0; i < ids.length; i += batchSize) {
      yield await this.userRowsById(ids.slice(i, i + batchSize));
    }
  }

  async getUser(id: string): Promise<AdminUserDetail> {
    const user = await this.prisma.user.findUnique({
      where: { id },
      include: {
        ...userInclude,
        orders: {
          include: orderInclude,
          orderBy: { createdAt: 'desc' },
          take: 100,
        },
        invitations: {
          select: {
            id: true,
            title: true,
            slug: true,
            status: true,
            updatedAt: true,
            disabledAt: true,
          },
          orderBy: { updatedAt: 'desc' },
          take: 100,
        },
        sessions: {
          where: { expiresAt: { gt: new Date() } },
          orderBy: { lastUsedAt: 'desc' },
          take: 50,
        },
      },
    });
    if (!user) {
      throw new NotFoundException({
        code: 'USER_NOT_FOUND',
        message: 'User not found',
      });
    }
    const [[row], suspendedBy, activity] = await Promise.all([
      this.withTotals([user]),
      user.suspendedById
        ? this.prisma.user.findUnique({
            where: { id: user.suspendedById },
            select: { id: true, name: true },
          })
        : null,
      this.audit.list({
        targetType: 'USER',
        targetId: id,
        page: 1,
        pageSize: 20,
      }),
    ]);
    return {
      ...row,
      suspension: user.suspendedAt
        ? {
            at: user.suspendedAt.toISOString(),
            reason: user.suspendedReason,
            by: suspendedBy,
          }
        : null,
      devices: user.sessions.map((s) => ({
        id: s.id,
        device: describeDevice(s.userAgent),
        ip: maskIp(s.ip),
        lastUsedAt: s.lastUsedAt.toISOString(),
        createdAt: s.createdAt.toISOString(),
      })),
      orders: user.orders.map(toOrderRow),
      invitationList: user.invitations.map((i) => ({
        ...i,
        updatedAt: i.updatedAt.toISOString(),
        disabledAt: i.disabledAt?.toISOString() ?? null,
      })),
      activity: activity.items,
    };
  }

  /** One count per filter tab, with the search applied. */
  private async userCounts(q: string | undefined) {
    const entries = await Promise.all(
      USER_FILTERS.map(
        async (f) =>
          [
            f,
            await this.prisma.user.count({ where: userWhere(f, q) }),
          ] as const,
      ),
    );
    return Object.fromEntries(entries) as Record<UserFilter, number>;
  }

  /**
   * Matching user ids in list order. For `spent` the order is computed here:
   * Prisma can't sort by a sum over a relation. Fine at this shop's scale (it
   * reads one id per customer); revisit with SQL if customers reach six digits.
   */
  private async orderedUserIds(query: ExportUsersQuery): Promise<string[]> {
    const where = userWhere(query.status, query.q);
    if (query.sort !== 'spent') {
      const rows = await this.prisma.user.findMany({
        where,
        select: { id: true },
        orderBy: userOrder(query.sort),
      });
      return rows.map((r) => r.id);
    }
    const [users, spent] = await Promise.all([
      this.prisma.user.findMany({
        where,
        select: { id: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.order.groupBy({
        by: ['userId'],
        where: { status: 'PAID' },
        _sum: { amountInPaise: true },
      }),
    ]);
    const totals = new Map(
      spent.map((s) => [s.userId, s._sum.amountInPaise ?? 0]),
    );
    // Stable sort: equal totals keep the newest-first order.
    return users
      .map((u) => ({ id: u.id, spent: totals.get(u.id) ?? 0 }))
      .sort((a, b) => b.spent - a.spent)
      .map((u) => u.id);
  }

  /** Full rows for these ids, in the same order. */
  private async userRowsById(ids: string[]): Promise<AdminUserRow[]> {
    if (ids.length === 0) return [];
    const users = await this.prisma.user.findMany({
      where: { id: { in: ids } },
      include: userInclude,
    });
    const rows = new Map((await this.withTotals(users)).map((r) => [r.id, r]));
    return ids.flatMap((id) => rows.get(id) ?? []);
  }

  /** Adds what _count can't give: money spent and live invitations. */
  private async withTotals(users: UserWithCounts[]): Promise<AdminUserRow[]> {
    if (users.length === 0) return [];
    const ids = users.map((u) => u.id);
    const [spent, live] = await Promise.all([
      this.prisma.order.groupBy({
        by: ['userId'],
        where: { status: 'PAID', userId: { in: ids } },
        _sum: { amountInPaise: true },
      }),
      this.prisma.invitation.groupBy({
        by: ['userId'],
        where: { status: 'PUBLISHED', disabledAt: null, userId: { in: ids } },
        _count: { _all: true },
      }),
    ]);
    const spentBy = new Map(
      spent.map((s) => [s.userId, s._sum.amountInPaise ?? 0]),
    );
    const liveBy = new Map(live.map((l) => [l.userId, l._count._all]));
    return users.map((u) =>
      toUserRow(u, spentBy.get(u.id) ?? 0, liveBy.get(u.id) ?? 0),
    );
  }

  async listTemplates(): Promise<AdminTemplateRow[]> {
    const [rows, paid] = await Promise.all([
      this.prisma.template.findMany({
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      }),
      this.prisma.order.groupBy({
        by: ['templateId'],
        where: { status: 'PAID' },
        _count: { _all: true },
      }),
    ]);
    const counts = new Map(paid.map((p) => [p.templateId, p._count._all]));
    const now = new Date();
    return rows.map((t) => ({
      id: t.id,
      slug: t.slug,
      name: t.name,
      description: t.description,
      category: t.category,
      tags: t.tags,
      priceInPaise: t.priceInPaise,
      ...discountView(t, now),
      isActive: t.isActive,
      sortOrder: t.sortOrder,
      seoTitle: t.seoTitle,
      seoDescription: t.seoDescription,
      updatedAt: t.updatedAt.toISOString(),
      paidOrders: counts.get(t.id) ?? 0,
    }));
  }

  async stats(now = new Date()): Promise<AdminStats> {
    // The first India-time midnight of the 30-day window, as a UTC instant.
    const todayIst = Math.floor((now.getTime() + IST_OFFSET_MS) / DAY_MS);
    const since = new Date((todayIst - 29) * DAY_MS - IST_OFFSET_MS);

    const [
      byStatus,
      daily,
      perTemplate,
      templates,
      users,
      newUsers,
      invites,
      invitesByStatus,
      activeUsers,
      newThisMonth,
      suspended,
    ] = await Promise.all([
      this.prisma.order.groupBy({
        by: ['status'],
        where: { status: { in: ['PAID', 'REFUNDED'] } },
        _count: { _all: true },
        _sum: { amountInPaise: true },
      }),
      this.prisma.$queryRaw<
        { day: string; orders: bigint; gross: bigint | null }[]
      >`
          SELECT to_char(("paidAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day,
                 count(*) AS orders,
                 sum("amountInPaise") AS gross
          FROM "Order"
          WHERE status IN ('PAID', 'REFUNDED') AND "paidAt" >= ${utcWallClock(since)}::timestamp
          GROUP BY 1`,
      this.prisma.order.groupBy({
        by: ['templateId'],
        where: { status: 'PAID' },
        _count: { _all: true },
        _sum: { amountInPaise: true },
      }),
      this.prisma.template.findMany({
        select: { id: true, slug: true, name: true },
      }),
      // Customers only: admin accounts aren't customers.
      this.prisma.user.count({ where: { role: 'USER', deletedAt: null } }),
      this.prisma.user.count({
        where: { role: 'USER', deletedAt: null, createdAt: { gte: since } },
      }),
      this.prisma.invitation.count(),
      this.prisma.invitation.groupBy({
        by: ['status'],
        where: { disabledAt: null },
        _count: { _all: true },
      }),
      this.prisma.user.count({
        where: { role: 'USER', deletedAt: null, lastSeenAt: { gte: since } },
      }),
      this.prisma.user.count({
        where: {
          role: 'USER',
          deletedAt: null,
          createdAt: { gte: istMonthStart(now) },
        },
      }),
      this.prisma.user.count({
        where: { deletedAt: null, suspendedAt: { not: null } },
      }),
    ]);

    const sum = (status: OrderStatus) =>
      byStatus.find((r) => r.status === status);
    const paid = sum('PAID');
    const refunded = sum('REFUNDED');
    const netInPaise = paid?._sum.amountInPaise ?? 0;
    const refundedInPaise = refunded?._sum.amountInPaise ?? 0;

    const perDay = new Map(daily.map((d) => [d.day, d]));
    const last30Days = Array.from({ length: 30 }, (_, i) => {
      const date = new Date((todayIst - 29 + i) * DAY_MS)
        .toISOString()
        .slice(0, 10);
      const row = perDay.get(date);
      return {
        date,
        orders: Number(row?.orders ?? 0),
        grossInPaise: Number(row?.gross ?? 0),
      };
    });

    const names = new Map(templates.map((t) => [t.id, t]));
    const byTemplate = perTemplate
      .map((p) => ({
        templateId: p.templateId,
        slug: names.get(p.templateId)?.slug ?? '',
        name: names.get(p.templateId)?.name ?? 'Unknown design',
        paidOrders: p._count._all,
        netInPaise: p._sum.amountInPaise ?? 0,
      }))
      .sort((a, b) => b.netInPaise - a.netInPaise);

    return {
      revenue: {
        grossInPaise: netInPaise + refundedInPaise,
        refundedInPaise,
        netInPaise,
        paidOrders: paid?._count._all ?? 0,
        refundedOrders: refunded?._count._all ?? 0,
      },
      last30Days,
      byTemplate,
      customers: {
        total: users,
        newLast30Days: newUsers,
        activeLast30Days: activeUsers,
        newThisMonth,
        suspended,
      },
      invitations: {
        total: invites,
        live:
          invitesByStatus.find((g) => g.status === 'PUBLISHED')?._count._all ??
          0,
        drafts:
          invitesByStatus.find((g) => g.status === 'DRAFT')?._count._all ?? 0,
        disabled:
          invites - invitesByStatus.reduce((n, g) => n + g._count._all, 0),
      },
    };
  }
}

const userInclude = {
  _count: {
    select: {
      orders: { where: { status: 'PAID' as const } },
      invitations: true,
    },
  },
} satisfies Prisma.UserInclude;

type UserWithCounts = Prisma.UserGetPayload<{ include: typeof userInclude }>;

function userWhere(
  filter: UserFilter,
  q: string | undefined,
): Prisma.UserWhereInput {
  const byFilter: Record<UserFilter, Prisma.UserWhereInput> = {
    all: {},
    active: { deletedAt: null, suspendedAt: null },
    suspended: { deletedAt: null, suspendedAt: { not: null } },
    unverified: { deletedAt: null, emailVerified: null },
    deleted: { deletedAt: { not: null } },
    admins: { deletedAt: null, role: 'ADMIN' },
  };
  return {
    ...byFilter[filter],
    ...(q && {
      OR: [
        { email: { contains: q, mode: 'insensitive' } },
        { name: { contains: q, mode: 'insensitive' } },
        { phone: { contains: q.replace(/\D/g, '') || q } },
        { id: q },
      ],
    }),
  };
}

function userOrder(
  sort: 'joined' | 'lastSeen' | 'spent',
): Prisma.UserOrderByWithRelationInput[] {
  return sort === 'lastSeen'
    ? [{ lastSeenAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }]
    : [{ createdAt: 'desc' }];
}

/** Midnight on the 1st of this month in India, as a UTC instant. */
function istMonthStart(now: Date): Date {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  return new Date(
    Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - IST_OFFSET_MS,
  );
}

function toOrderRow(o: OrderWithRelations): AdminOrderRow {
  return {
    id: o.id,
    status: o.status,
    amountInPaise: o.amountInPaise,
    listPriceInPaise: o.listPriceInPaise,
    discountPercent: o.discountPercent,
    currency: o.currency,
    createdAt: o.createdAt.toISOString(),
    paidAt: o.paidAt?.toISOString() ?? null,
    refundedAt: o.refundedAt?.toISOString() ?? null,
    razorpayOrderId: o.razorpayOrderId,
    razorpayPaymentId: o.razorpayPaymentId,
    razorpayRefundId: o.razorpayRefundId,
    user: {
      id: o.user.id,
      name: o.user.name,
      email: o.user.email,
      deleted: o.user.deletedAt !== null,
    },
    template: o.template,
    invitation: o.invitation,
  };
}

function toUserRow(
  u: UserWithCounts,
  spentInPaise: number,
  liveInvitations: number,
): AdminUserRow {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    phone: u.phone,
    role: u.role,
    status: u.deletedAt ? 'deleted' : u.suspendedAt ? 'suspended' : 'active',
    emailVerified: u.emailVerified !== null,
    signInMethods: [
      ...(u.passwordHash ? (['password'] as const) : []),
      ...(u.googleId ? (['google'] as const) : []),
    ],
    createdAt: u.createdAt.toISOString(),
    deletedAt: u.deletedAt?.toISOString() ?? null,
    lastSeenAt: u.lastSeenAt?.toISOString() ?? null,
    paidOrders: u._count.orders,
    spentInPaise,
    invitations: u._count.invitations,
    liveInvitations,
  };
}

/**
 * Prisma stores DateTime as UTC in `timestamp without time zone`. Passing the
 * bound as a plain UTC wall-clock string keeps the comparison independent of
 * the database session's time zone.
 */
function utcWallClock(date: Date): string {
  return date.toISOString().replace('T', ' ').replace('Z', '');
}

function paginate<T>(
  items: T[],
  query: { page: number; pageSize: number },
  total: number,
): Paginated<T> {
  return {
    items,
    page: query.page,
    pageSize: query.pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
  };
}

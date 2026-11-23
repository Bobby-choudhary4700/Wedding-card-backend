import { Injectable, NotFoundException } from '@nestjs/common';
import type {
  OrderStatus,
  Prisma,
  Role,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { Paginated } from '../templates/templates.service.js';
import type { ListOrdersQuery, ListUsersQuery } from './admin.schemas.js';

export interface AdminOrderRow {
  id: string;
  status: OrderStatus;
  amountInPaise: number;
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

export interface AdminUserRow {
  id: string;
  name: string;
  email: string;
  role: Role;
  emailVerified: boolean;
  signInMethods: ('password' | 'google')[];
  createdAt: string;
  deletedAt: string | null;
  paidOrders: number;
  invitations: number;
}

export interface AdminUserDetail extends AdminUserRow {
  orders: AdminOrderRow[];
  invitationList: {
    id: string;
    title: string;
    slug: string;
    status: string;
    updatedAt: string;
  }[];
}

export interface AdminTemplateRow {
  id: string;
  slug: string;
  componentKey: string;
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
  customers: { total: number; newLast30Days: number };
  invitations: { total: number; published: number };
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
  constructor(private readonly prisma: PrismaService) {}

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

  async listUsers(query: ListUsersQuery): Promise<Paginated<AdminUserRow>> {
    const where: Prisma.UserWhereInput = query.q
      ? {
          OR: [
            { email: { contains: query.q, mode: 'insensitive' } },
            { name: { contains: query.q, mode: 'insensitive' } },
            { id: query.q },
          ],
        }
      : {};
    const [total, rows] = await Promise.all([
      this.prisma.user.count({ where }),
      this.prisma.user.findMany({
        where,
        include: userCounts,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
    ]);
    return paginate(rows.map(toUserRow), query, total);
  }

  async getUser(id: string): Promise<AdminUserDetail> {
    const user = await this.prisma.user.findUnique({
      where: { id },
      include: {
        ...userCounts,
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
          },
          orderBy: { updatedAt: 'desc' },
          take: 100,
        },
      },
    });
    if (!user) {
      throw new NotFoundException({
        code: 'USER_NOT_FOUND',
        message: 'User not found',
      });
    }
    return {
      ...toUserRow(user),
      orders: user.orders.map(toOrderRow),
      invitationList: user.invitations.map((i) => ({
        ...i,
        updatedAt: i.updatedAt.toISOString(),
      })),
    };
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
    return rows.map((t) => ({
      id: t.id,
      slug: t.slug,
      componentKey: t.componentKey,
      name: t.name,
      description: t.description,
      category: t.category,
      tags: t.tags,
      priceInPaise: t.priceInPaise,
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
      published,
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
      this.prisma.invitation.count({ where: { status: 'PUBLISHED' } }),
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
      customers: { total: users, newLast30Days: newUsers },
      invitations: { total: invites, published },
    };
  }
}

const userCounts = {
  _count: {
    select: {
      orders: { where: { status: 'PAID' as const } },
      invitations: true,
    },
  },
} satisfies Prisma.UserInclude;

function toOrderRow(o: OrderWithRelations): AdminOrderRow {
  return {
    id: o.id,
    status: o.status,
    amountInPaise: o.amountInPaise,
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
  u: Prisma.UserGetPayload<{ include: typeof userCounts }>,
): AdminUserRow {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    emailVerified: u.emailVerified !== null,
    signInMethods: [
      ...(u.passwordHash ? (['password'] as const) : []),
      ...(u.googleId ? (['google'] as const) : []),
    ],
    createdAt: u.createdAt.toISOString(),
    deletedAt: u.deletedAt?.toISOString() ?? null,
    paidOrders: u._count.orders,
    invitations: u._count.invitations,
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

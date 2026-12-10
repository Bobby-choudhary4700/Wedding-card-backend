import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type {
  InvitationDisabledReason,
  OrderStatus,
  Prisma,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  AdminAuditService,
  type AdminActionRow,
} from '../audit/admin-audit.service.js';
import { MailService } from '../mail/mail.service.js';
import { TemplatePagesService } from '../templates/template-pages.service.js';
import type { Paginated } from '../templates/templates.service.js';
import type { AdminUserStatus } from './admin-queries.service.js';
import {
  INVITATION_FILTERS,
  type InvitationFilter,
  type ListInvitationsQuery,
} from './admin.schemas.js';

/** Disabled wins: a disabled published link is "disabled", not "live". */
export type AdminInvitationStatus = 'live' | 'draft' | 'disabled';

export interface AdminInvitationRow {
  id: string;
  slug: string;
  title: string;
  /** https://<slug>.<invite host>/ */
  url: string;
  status: AdminInvitationStatus;
  /** Published by the owner (true for a disabled link that was live). */
  published: boolean;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  disabled: {
    at: string;
    reason: InvitationDisabledReason;
    note: string | null;
  } | null;
  template: { id: string; slug: string; name: string };
  owner: { id: string; name: string; email: string; status: AdminUserStatus };
}

export interface AdminInvitationList extends Paginated<AdminInvitationRow> {
  /** How many links each filter tab has, with the search and design applied. */
  counts: Record<InvitationFilter, number>;
  /** Every design, for the "filter by design" menu. */
  designs: { slug: string; name: string }[];
}

export interface AdminInvitationDetail extends AdminInvitationRow {
  allowIndex: boolean;
  disabledBy: { id: string; name: string } | null;
  order: {
    id: string;
    status: OrderStatus;
    amountInPaise: number;
    receiptNumber: string | null;
    paidAt: string | null;
  };
  /** The newest admin actions on this link. */
  activity: AdminActionRow[];
}

const include = {
  template: { select: { id: true, slug: true, name: true } },
  user: {
    select: {
      id: true,
      name: true,
      email: true,
      deletedAt: true,
      suspendedAt: true,
    },
  },
} satisfies Prisma.InvitationInclude;

type InvitationWithOwner = Prisma.InvitationGetPayload<{
  include: typeof include;
}>;

const notFound = () =>
  new NotFoundException({
    code: 'INVITATION_NOT_FOUND',
    message: 'Invitation not found',
  });

/**
 * Admin view of every invitation link: the list and detail pages, a preview
 * of the page, and taking a link offline (guests then get a 410 page) or
 * putting it back. Disabling and enabling are logged and emailed to the owner.
 */
@Injectable()
export class AdminInvitationsService {
  private readonly logger = new Logger(AdminInvitationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AdminAuditService,
    private readonly mail: MailService,
    private readonly pages: TemplatePagesService,
  ) {}

  async list(query: ListInvitationsQuery): Promise<AdminInvitationList> {
    const where = invitationWhere(query.status, query.q, query.template);
    const [total, rows, counts, designs] = await Promise.all([
      this.prisma.invitation.count({ where }),
      this.prisma.invitation.findMany({
        where,
        include,
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.counts(query.q, query.template),
      this.prisma.template.findMany({
        select: { slug: true, name: true },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      }),
    ]);
    return {
      items: rows.map((r) => this.toRow(r)),
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
      counts,
      designs,
    };
  }

  async get(id: string): Promise<AdminInvitationDetail> {
    const row = await this.prisma.invitation.findUnique({
      where: { id },
      include: {
        ...include,
        order: {
          select: {
            id: true,
            status: true,
            amountInPaise: true,
            receiptNumber: true,
            paidAt: true,
          },
        },
      },
    });
    if (!row) throw notFound();
    const [disabledBy, activity] = await Promise.all([
      row.disabledById
        ? this.prisma.user.findUnique({
            where: { id: row.disabledById },
            select: { id: true, name: true },
          })
        : null,
      this.audit.list({
        targetType: 'INVITATION',
        targetId: id,
        page: 1,
        pageSize: 20,
      }),
    ]);
    return {
      ...this.toRow(row),
      allowIndex: row.allowIndex,
      disabledBy,
      order: {
        ...row.order,
        paidAt: row.order.paidAt?.toISOString() ?? null,
      },
      activity: activity.items,
    };
  }

  /**
   * The page as the owner last saved it, whatever its status, for the admin's
   * sandboxed preview. Not the live response: no 410, no share tags.
   */
  async preview(id: string): Promise<{ html: string }> {
    const row = await this.prisma.invitation.findUnique({
      where: { id },
      select: {
        data: true,
        template: { select: { id: true, html: true, updatedAt: true } },
      },
    });
    if (!row) throw notFound();
    return {
      html: await this.pages.renderPreview(
        row.template,
        row.data as Record<string, unknown>,
      ),
    };
  }

  /**
   * Takes the link offline with a note for the owner. A link the owner's
   * suspension took offline becomes an admin decision (so reactivating the
   * account won't bring it back).
   */
  async disable(id: string, note: string, adminId: string): Promise<void> {
    const inv = await this.prisma.invitation.findUnique({
      where: { id },
      include,
    });
    if (!inv) throw notFound();
    const alreadyDisabled = () =>
      new ConflictException({
        code: 'ALREADY_DISABLED',
        message: 'This link is already offline',
      });
    if (inv.disabledReason === 'ADMIN') throw alreadyDisabled();

    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.invitation.updateMany({
        where: {
          id,
          OR: [{ disabledAt: null }, { disabledReason: 'ACCOUNT_SUSPENDED' }],
        },
        data: {
          disabledAt: new Date(),
          disabledReason: 'ADMIN',
          disabledNote: note,
          disabledById: adminId,
        },
      });
      if (count === 0) throw alreadyDisabled(); // disabled meanwhile
      await this.audit.record(
        {
          adminId,
          action: 'invitation.disable',
          targetType: 'INVITATION',
          targetId: id,
          details: { note, wasLive: inv.status === 'PUBLISHED' },
        },
        tx,
      );
    });

    this.logger.log('Invitation disabled', { invitationId: id, adminId });
    if (!inv.user.deletedAt) {
      await this.mail.sendInvitationDisabled(
        inv.user.email,
        inv.user.name,
        { title: inv.title, url: this.pages.inviteUrl(inv.slug) },
        note,
      );
    }
  }

  /** Puts the link back as it was (live if it was published). */
  async enable(id: string, adminId: string): Promise<void> {
    const inv = await this.prisma.invitation.findUnique({
      where: { id },
      include,
    });
    if (!inv) throw notFound();
    if (!inv.disabledAt) return;

    const changed = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.invitation.updateMany({
        where: { id, disabledAt: { not: null } },
        data: {
          disabledAt: null,
          disabledReason: null,
          disabledNote: null,
          disabledById: null,
        },
      });
      if (count === 0) return false;
      await this.audit.record(
        {
          adminId,
          action: 'invitation.enable',
          targetType: 'INVITATION',
          targetId: id,
          details: { previousReason: inv.disabledReason },
        },
        tx,
      );
      return true;
    });
    if (!changed) return;

    this.logger.log('Invitation enabled', { invitationId: id, adminId });
    if (!inv.user.deletedAt) {
      await this.mail.sendInvitationEnabled(inv.user.email, inv.user.name, {
        title: inv.title,
        url: this.pages.inviteUrl(inv.slug),
        live: inv.status === 'PUBLISHED',
      });
    }
  }

  /** One count per filter tab, with the search and design applied. */
  private async counts(
    q: string | undefined,
    template: string | undefined,
  ): Promise<Record<InvitationFilter, number>> {
    const entries = await Promise.all(
      INVITATION_FILTERS.map(
        async (f) =>
          [
            f,
            await this.prisma.invitation.count({
              where: invitationWhere(f, q, template),
            }),
          ] as const,
      ),
    );
    return Object.fromEntries(entries) as Record<InvitationFilter, number>;
  }

  private toRow(row: InvitationWithOwner): AdminInvitationRow {
    return {
      id: row.id,
      slug: row.slug,
      title: row.title,
      url: this.pages.inviteUrl(row.slug),
      status: row.disabledAt
        ? 'disabled'
        : row.status === 'PUBLISHED'
          ? 'live'
          : 'draft',
      published: row.status === 'PUBLISHED',
      publishedAt: row.publishedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      disabled:
        row.disabledAt && row.disabledReason
          ? {
              at: row.disabledAt.toISOString(),
              reason: row.disabledReason,
              note: row.disabledNote,
            }
          : null,
      template: row.template,
      owner: {
        id: row.user.id,
        name: row.user.name,
        email: row.user.email,
        status: row.user.deletedAt
          ? 'deleted'
          : row.user.suspendedAt
            ? 'suspended'
            : 'active',
      },
    };
  }
}

/**
 * A search can be a pasted link: "https://priya-weds-arjun.example.com/"
 * matches the slug "priya-weds-arjun".
 */
export function slugFromSearch(q: string): string {
  const lower = q
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '');
  return lower.split(/[./?#]/)[0] ?? lower;
}

function invitationWhere(
  filter: InvitationFilter,
  q: string | undefined,
  template: string | undefined,
): Prisma.InvitationWhereInput {
  const and: Prisma.InvitationWhereInput[] = [];
  if (filter === 'live') and.push({ status: 'PUBLISHED', disabledAt: null });
  if (filter === 'draft') and.push({ status: 'DRAFT', disabledAt: null });
  if (filter === 'disabled') and.push({ disabledAt: { not: null } });
  if (template) and.push({ template: { slug: template } });
  if (q) {
    const slug = slugFromSearch(q);
    and.push({
      OR: [
        ...(slug ? [{ slug: { contains: slug } }] : []),
        { title: { contains: q, mode: 'insensitive' } },
        { user: { email: { contains: q, mode: 'insensitive' } } },
        { user: { name: { contains: q, mode: 'insensitive' } } },
      ],
    });
  }
  return { AND: and };
}

import { Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type {
  Invitation,
  Prisma,
  Template,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';

export interface InvitationSummary {
  id: string;
  title: string;
  slug: string;
  status: Invitation['status'];
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
  template: { slug: string; name: string; componentKey: string };
}

export interface InvitationDetail extends InvitationSummary {
  data: Record<string, unknown>;
}

type WithTemplate = Invitation & {
  template: Pick<Template, 'slug' | 'name' | 'componentKey'>;
};

const templateSelect = {
  select: { slug: true, name: true, componentKey: true },
} as const;

@Injectable()
export class InvitationsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Creates the invitation for a just-paid order, pre-filled with the
   * template's sample content. Call it inside the fulfilment transaction.
   */
  async createForOrder(
    tx: Prisma.TransactionClient,
    params: {
      userId: string;
      orderId: string;
      template: Pick<Template, 'id' | 'slug' | 'name' | 'defaultData'>;
    },
  ): Promise<Invitation> {
    return tx.invitation.create({
      data: {
        userId: params.userId,
        orderId: params.orderId,
        templateId: params.template.id,
        slug: await uniqueSlug(tx, params.template.slug),
        title: `${params.template.name} invitation`,
        data: params.template.defaultData as Prisma.InputJsonValue,
      },
    });
  }

  async listForUser(userId: string): Promise<InvitationSummary[]> {
    const rows = await this.prisma.invitation.findMany({
      where: { userId },
      include: { template: templateSelect },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(toSummary);
  }

  /** The caller's own invitation. Someone else's id gets the same 404 as a missing one. */
  async getForUser(userId: string, id: string): Promise<InvitationDetail> {
    const row = await this.prisma.invitation.findFirst({
      where: { id, userId },
      include: { template: templateSelect },
    });
    if (!row) {
      throw new NotFoundException({
        code: 'INVITATION_NOT_FOUND',
        message: 'Invitation not found',
      });
    }
    return { ...toSummary(row), data: row.data as Record<string, unknown> };
  }
}

function toSummary(row: WithTemplate): InvitationSummary {
  return {
    id: row.id,
    title: row.title,
    slug: row.slug,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    publishedAt: row.publishedAt?.toISOString() ?? null,
    template: row.template,
  };
}

/** "royal-marigold-k3x9p2qa": the template slug plus 8 random base-36 characters. */
async function uniqueSlug(
  tx: Prisma.TransactionClient,
  base: string,
): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const suffix = [...randomBytes(8)]
      .map((b) => (b % 36).toString(36))
      .join('');
    const slug = `${base}-${suffix}`;
    const taken = await tx.invitation.findUnique({
      where: { slug },
      select: { id: true },
    });
    if (!taken) return slug;
  }
  throw new Error('Could not generate a unique invitation slug');
}

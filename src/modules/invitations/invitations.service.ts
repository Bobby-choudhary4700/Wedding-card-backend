import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type {
  Invitation,
  Prisma,
  Template,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { MediaService } from '../media/media.service.js';
import {
  schemaToZod,
  type TemplateSchema,
} from '../templates/template-schema.js';
import { collectImageUrls } from './invitation-images.js';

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
  /** The design's editable fields, for the editor. */
  schema: TemplateSchema;
}

export interface UpdateInvitationInput {
  title?: string;
  data?: Record<string, unknown>;
  /** The updatedAt the client last saw. If it's stale, the save is refused (409). */
  baseUpdatedAt?: string;
}

/** Saved content above this size is refused. Real invitations are a few KB. */
const MAX_DATA_BYTES = 200_000;

type WithTemplate = Invitation & {
  template: Pick<Template, 'slug' | 'name' | 'componentKey' | 'schema'>;
};

const templateSelect = {
  select: { slug: true, name: true, componentKey: true, schema: true },
} as const;

@Injectable()
export class InvitationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaService,
  ) {}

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
    return toDetail(await this.findOwn(userId, id));
  }

  /**
   * Autosave from the editor. Content is validated in draft mode (blanks are
   * fine, but malformed values aren't), and photos must be the owner's own uploads.
   */
  async update(
    userId: string,
    id: string,
    input: UpdateInvitationInput,
  ): Promise<InvitationDetail> {
    const current = await this.findOwn(userId, id);
    const schema = current.template.schema as unknown as TemplateSchema;
    let data: Record<string, unknown> | undefined;

    if (input.data !== undefined) {
      const parsed = schemaToZod(schema, 'draft').safeParse(input.data);
      if (!parsed.success) {
        throw validationError(
          parsed.error.issues.map((i) => ({
            path: i.path.map(String).join('.'),
            message: i.message,
          })),
        );
      }
      data = parsed.data;

      const allowed = this.media.allowedImagePrefixes(userId);
      const foreign = collectImageUrls(schema, data).filter(
        ({ url }) => !allowed.some((prefix) => url.startsWith(prefix)),
      );
      if (foreign.length > 0) {
        throw validationError(
          foreign.map(({ path }) => ({
            path,
            message: 'Please upload this photo through the editor',
          })),
        );
      }

      if (Buffer.byteLength(JSON.stringify(data)) > MAX_DATA_BYTES) {
        throw new BadRequestException({
          code: 'DATA_TOO_LARGE',
          message: 'This invitation has too much content to save',
        });
      }
    }

    const { count } = await this.prisma.invitation.updateMany({
      where: {
        id,
        userId,
        ...(input.baseUpdatedAt && {
          updatedAt: new Date(input.baseUpdatedAt),
        }),
      },
      data: {
        ...(input.title !== undefined && { title: input.title }),
        ...(data !== undefined && { data: data as Prisma.InputJsonValue }),
      },
    });
    if (count === 0) {
      throw new ConflictException({
        code: 'STALE_INVITATION',
        message:
          'This invitation was changed somewhere else (maybe in another tab). Reload to get the latest version.',
      });
    }
    return this.getForUser(userId, id);
  }

  private async findOwn(userId: string, id: string): Promise<WithTemplate> {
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
    return row;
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
    template: {
      slug: row.template.slug,
      name: row.template.name,
      componentKey: row.template.componentKey,
    },
  };
}

function toDetail(row: WithTemplate): InvitationDetail {
  return {
    ...toSummary(row),
    data: row.data as Record<string, unknown>,
    schema: row.template.schema as unknown as TemplateSchema,
  };
}

function validationError(details: { path: string; message: string }[]) {
  return new BadRequestException({
    code: 'VALIDATION_ERROR',
    message: 'Some details need fixing',
    details,
  });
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

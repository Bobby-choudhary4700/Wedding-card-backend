import {
  BadRequestException,
  ConflictException,
  GoneException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import {
  Prisma,
  type Invitation,
  type InvitationDisabledReason,
  type Template,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { MediaService } from '../media/media.service.js';
import { TemplatePagesService } from '../templates/template-pages.service.js';
import type { TemplateShare } from '../templates/template-manifest.js';
import {
  schemaToZod,
  type DataMode,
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
  /** Where guests open it: https://<slug>.<invite host>/ (live only once published). */
  url: string;
  template: { slug: string; name: string; thumbnailUrl: string | null };
  /**
   * Set while the site team has taken the link offline: guests get a
   * "not available" page, and it can't be published or renamed.
   */
  disabled: {
    at: string;
    reason: InvitationDisabledReason;
    /** The admin's note for the owner (reason ADMIN only). */
    note: string | null;
  } | null;
}

export interface InvitationDetail extends InvitationSummary {
  data: Record<string, unknown>;
  /** The design's editable fields, for the editor. */
  schema: TemplateSchema;
  allowIndex: boolean;
  /** Link-preview patterns, also used to suggest a link. */
  share: TemplateShare | null;
}

/** What a guest's browser gets: the page content, and nothing about the owner. */
export interface PublicInvitation {
  slug: string;
  data: Record<string, unknown>;
  share: TemplateShare | null;
  allowIndex: boolean;
  publishedAt: string;
  updatedAt: string;
}

/**
 * Public links are subdomains: https://<slug>.<invite host>. 3–60 lowercase
 * letters, digits and single hyphens, which is also a valid DNS label.
 */
export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){2,59}$/;

export interface UpdateInvitationInput {
  title?: string;
  data?: Record<string, unknown>;
  /** The updatedAt the client last saw. If it's stale, the save is refused (409). */
  baseUpdatedAt?: string;
}

/** Subdomains the site may need itself, so customers can't take them. */
export const RESERVED_SLUGS = new Set([
  'www',
  'api',
  'app',
  'admin',
  'dashboard',
  'login',
  'mail',
  'email',
  'smtp',
  'imap',
  'pop',
  'webmail',
  'cdn',
  'static',
  'assets',
  'media',
  'files',
  'images',
  'img',
  'help',
  'support',
  'blog',
  'status',
  'docs',
  'dev',
  'staging',
  'test',
  'demo',
  'preview',
  'invite',
  'invites',
  'ns1',
  'ns2',
  'ftp',
  'shop',
  'store',
  'account',
  'billing',
  'pay',
  'payments',
  'auth',
]);

/** A guest opened a link the site team took offline. */
const invitationGone = () =>
  new GoneException({
    code: 'INVITATION_DISABLED',
    message: 'This invitation has been taken offline',
  });

/** The owner tried to publish or rename a link the site team took offline. */
const disabledForOwner = () =>
  new ConflictException({
    code: 'INVITATION_DISABLED',
    message:
      'The site team has taken this invitation offline, so it can’t be published or renamed. You can still edit it. Contact us if you think this is a mistake.',
  });

/** Saved content above this size is refused. Real invitations are a few KB. */
const MAX_DATA_BYTES = 200_000;

type WithTemplate = Invitation & {
  template: Pick<
    Template,
    'slug' | 'name' | 'thumbnailKey' | 'schema' | 'share'
  >;
};

const templateSelect = {
  select: {
    slug: true,
    name: true,
    thumbnailKey: true,
    schema: true,
    share: true,
  },
} as const;

@Injectable()
export class InvitationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaService,
    private readonly pages: TemplatePagesService,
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
    return rows.map((row) => this.toSummary(row));
  }

  /** The caller's own invitation. Someone else's id gets the same 404 as a missing one. */
  async getForUser(userId: string, id: string): Promise<InvitationDetail> {
    return this.toDetail(await this.findOwn(userId, id));
  }

  /**
   * The editor's live preview: the design rendered with unsaved content.
   * Nothing is stored. The content isn't schema-checked (it may be a
   * half-typed draft), but rendering only ever uses well-formed values.
   */
  async preview(
    userId: string,
    id: string,
    data: Record<string, unknown>,
  ): Promise<{ html: string }> {
    if (Buffer.byteLength(JSON.stringify(data)) > MAX_DATA_BYTES) {
      throw new BadRequestException({
        code: 'DATA_TOO_LARGE',
        message: 'This invitation has too much content to preview',
      });
    }
    const own = await this.prisma.invitation.findFirst({
      where: { id, userId },
      select: {
        template: { select: { id: true, html: true, updatedAt: true } },
      },
    });
    if (!own) {
      throw new NotFoundException({
        code: 'INVITATION_NOT_FOUND',
        message: 'Invitation not found',
      });
    }
    return { html: await this.pages.renderPreview(own.template, data) };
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
      // A live invitation must stay complete: guests are looking at it.
      const mode: DataMode =
        current.status === 'PUBLISHED' ? 'publish' : 'draft';
      data = this.validateData(userId, schema, input.data, mode);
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

  // ── Publishing ─────────────────────────────────────────────────────────

  async slugAvailability(
    userId: string,
    slug: string,
  ): Promise<{ slug: string; available: boolean; reason?: string }> {
    if (!SLUG_PATTERN.test(slug)) {
      return {
        slug,
        available: false,
        reason:
          'Use 3–60 lowercase letters, numbers and single hyphens (like priya-weds-arjun)',
      };
    }
    if (RESERVED_SLUGS.has(slug)) {
      return { slug, available: false, reason: 'This link is reserved' };
    }
    const taken = await this.prisma.invitation.findUnique({
      where: { slug },
      select: { userId: true },
    });
    return taken && taken.userId !== userId
      ? { slug, available: false, reason: 'This link is already taken' }
      : { slug, available: true };
  }

  async setSlug(
    userId: string,
    id: string,
    slug: string,
  ): Promise<InvitationDetail> {
    const current = await this.findOwn(userId, id);
    if (current.disabledAt) throw disabledForOwner();
    if (!SLUG_PATTERN.test(slug)) {
      throw validationError([
        {
          path: 'slug',
          message: 'Use 3–60 lowercase letters, numbers and single hyphens',
        },
      ]);
    }
    if (RESERVED_SLUGS.has(slug)) {
      throw new ConflictException({
        code: 'SLUG_RESERVED',
        message: 'This link is reserved',
      });
    }
    try {
      await this.prisma.invitation.update({ where: { id }, data: { slug } });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException({
          code: 'SLUG_TAKEN',
          message: 'This link is already taken',
        });
      }
      throw error;
    }
    return this.getForUser(userId, id);
  }

  /** Makes the invitation public at its link, once every required detail is filled in. */
  async publish(
    userId: string,
    id: string,
    options: { allowIndex?: boolean },
  ): Promise<InvitationDetail> {
    const current = await this.findOwn(userId, id);
    if (current.disabledAt) throw disabledForOwner();
    const schema = current.template.schema as unknown as TemplateSchema;
    const data = this.validateData(
      userId,
      schema,
      current.data as Record<string, unknown>,
      'publish',
    );
    await this.prisma.invitation.update({
      where: { id },
      data: {
        data: data as Prisma.InputJsonValue,
        status: 'PUBLISHED',
        publishedAt: current.publishedAt ?? new Date(),
        ...(options.allowIndex !== undefined && {
          allowIndex: options.allowIndex,
        }),
      },
    });
    return this.getForUser(userId, id);
  }

  async unpublish(userId: string, id: string): Promise<InvitationDetail> {
    await this.findOwn(userId, id);
    await this.prisma.invitation.update({
      where: { id },
      data: { status: 'DRAFT' },
    });
    return this.getForUser(userId, id);
  }

  /**
   * A published invitation, for guests. Drafts and unknown links get the
   * same 404; a link the site team took offline gets a 410.
   */
  async getPublic(slug: string): Promise<PublicInvitation> {
    const row = await this.prisma.invitation.findFirst({
      where: { slug, status: 'PUBLISHED' },
      include: { template: templateSelect },
    });
    if (!row?.publishedAt) {
      throw new NotFoundException({
        code: 'INVITATION_NOT_FOUND',
        message: 'This invitation does not exist or is not published',
      });
    }
    if (row.disabledAt) throw invitationGone();
    return {
      slug: row.slug,
      data: row.data as Record<string, unknown>,
      share: (row.template.share as TemplateShare | null) ?? null,
      allowIndex: row.allowIndex,
      publishedAt: row.publishedAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  /** Schema check (draft or publish), own photos only, size cap. */
  private validateData(
    userId: string,
    schema: TemplateSchema,
    input: Record<string, unknown>,
    mode: DataMode,
  ): Record<string, unknown> {
    const parsed = schemaToZod(schema, mode).safeParse(input);
    if (!parsed.success) {
      throw validationError(
        parsed.error.issues.map((i) => ({
          path: i.path.map(String).join('.'),
          message: i.message,
        })),
      );
    }
    const data = parsed.data;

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
    return data;
  }

  private toSummary(row: WithTemplate): InvitationSummary {
    return {
      id: row.id,
      title: row.title,
      slug: row.slug,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      publishedAt: row.publishedAt?.toISOString() ?? null,
      url: this.pages.inviteUrl(row.slug),
      template: {
        slug: row.template.slug,
        name: row.template.name,
        thumbnailUrl: row.template.thumbnailKey
          ? this.pages.absoluteFileUrl(row.template.thumbnailKey)
          : null,
      },
      disabled:
        row.disabledAt && row.disabledReason
          ? {
              at: row.disabledAt.toISOString(),
              reason: row.disabledReason,
              note: row.disabledNote,
            }
          : null,
    };
  }

  private toDetail(row: WithTemplate): InvitationDetail {
    return {
      ...this.toSummary(row),
      data: row.data as Record<string, unknown>,
      schema: row.template.schema as unknown as TemplateSchema,
      allowIndex: row.allowIndex,
      share: (row.template.share as TemplateShare | null) ?? null,
    };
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

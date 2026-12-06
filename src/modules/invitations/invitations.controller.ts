import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth.types.js';
import { CurrentUser, Public } from '../auth/decorators/auth.decorators.js';
import { TemplatePagesService } from '../templates/template-pages.service.js';
import { sendPage } from '../templates/templates.controller.js';
import {
  InvitationsService,
  type InvitationDetail,
  type InvitationSummary,
  type PublicInvitation,
} from './invitations.service.js';

const idParam = z.string().regex(/^[a-z0-9]{10,40}$/);

const updateSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, 'Give your invitation a name')
      .max(80)
      .optional(),
    // Shape-checked against the design's schema in the service.
    data: z.record(z.string(), z.unknown()).optional(),
    baseUpdatedAt: z.iso.datetime().optional(),
  })
  .refine((v) => v.title !== undefined || v.data !== undefined, {
    message: 'Nothing to update',
  });

const slugQuery = z.object({
  slug: z.string().trim().toLowerCase().max(80),
});
const slugBody = z.object({ slug: z.string().trim().toLowerCase().max(80) });
const publishBody = z.object({ allowIndex: z.boolean().optional() });
const previewBody = z.object({ data: z.record(z.string(), z.unknown()) });

/** The signed-in customer's own invitations. */
@Controller('invitations')
export class InvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  @Get()
  list(@CurrentUser() user: AuthUser): Promise<InvitationSummary[]> {
    return this.invitations.listForUser(user.id);
  }

  // Declared before ':id', so "slug-available" isn't read as an id.
  @Get('slug-available')
  slugAvailable(
    @CurrentUser() user: AuthUser,
    @Query({ schema: slugQuery }) query: z.infer<typeof slugQuery>,
  ) {
    return this.invitations.slugAvailability(user.id, query.slug);
  }

  @Get(':id')
  get(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: idParam }) id: string,
  ): Promise<InvitationDetail> {
    return this.invitations.getForUser(user.id, id);
  }

  /** The editor's live preview: unsaved content rendered into the design. */
  @Throttle({ default: { limit: 240, ttl: 60_000 } })
  @Post(':id/preview')
  @HttpCode(HttpStatus.OK)
  preview(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: previewBody }) body: z.infer<typeof previewBody>,
  ): Promise<{ html: string }> {
    return this.invitations.preview(user.id, id, body.data);
  }

  /** Editor autosave. */
  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: updateSchema }) body: z.infer<typeof updateSchema>,
  ): Promise<InvitationDetail> {
    return this.invitations.update(user.id, id, body);
  }

  @Patch(':id/slug')
  setSlug(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: slugBody }) body: z.infer<typeof slugBody>,
  ): Promise<InvitationDetail> {
    return this.invitations.setSlug(user.id, id, body.slug);
  }

  @Post(':id/publish')
  @HttpCode(HttpStatus.OK)
  publish(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: publishBody }) body: z.infer<typeof publishBody>,
  ): Promise<InvitationDetail> {
    return this.invitations.publish(user.id, id, body);
  }

  @Post(':id/unpublish')
  @HttpCode(HttpStatus.OK)
  unpublish(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: idParam }) id: string,
  ): Promise<InvitationDetail> {
    return this.invitations.unpublish(user.id, id);
  }
}

/** Guests: read a published invitation by its link. */
@Public()
@Controller('public/invitations')
export class PublicInvitationsController {
  constructor(
    private readonly invitations: InvitationsService,
    private readonly pages: TemplatePagesService,
  ) {}

  @Get(':slug')
  // Customers expect edits to show up at once, so don't let anything cache it for long.
  @Header('Cache-Control', 'public, max-age=0, must-revalidate')
  get(
    @Param('slug', { schema: z.string().max(80) }) slug: string,
  ): Promise<PublicInvitation> {
    return this.invitations.getPublic(slug.toLowerCase());
  }

  /**
   * The invitation page itself (HTML), which the frontend serves at
   * https://<slug>.<invite host>/. Rendered fresh on every visit, so edits
   * show at once. Its CSP sandboxes it.
   */
  @Get(':slug/page')
  async page(
    @Param('slug', { schema: z.string().max(80) }) slug: string,
    @Res() res: Response,
  ): Promise<void> {
    const { html, csp } = await this.pages.renderLive(slug.toLowerCase());
    sendPage(res, html, csp, 'public, max-age=0, must-revalidate');
  }
}

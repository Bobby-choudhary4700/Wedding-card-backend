import { Body, Controller, Get, Param, Patch } from '@nestjs/common';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth.types.js';
import { CurrentUser } from '../auth/decorators/auth.decorators.js';
import {
  InvitationsService,
  type InvitationDetail,
  type InvitationSummary,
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

/** The signed-in customer's own invitations. */
@Controller('invitations')
export class InvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  @Get()
  list(@CurrentUser() user: AuthUser): Promise<InvitationSummary[]> {
    return this.invitations.listForUser(user.id);
  }

  @Get(':id')
  get(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: idParam }) id: string,
  ): Promise<InvitationDetail> {
    return this.invitations.getForUser(user.id, id);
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
}

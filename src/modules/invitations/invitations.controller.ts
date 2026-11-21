import { Controller, Get, Param } from '@nestjs/common';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth.types.js';
import { CurrentUser } from '../auth/decorators/auth.decorators.js';
import {
  InvitationsService,
  type InvitationDetail,
  type InvitationSummary,
} from './invitations.service.js';

const idParam = z.string().regex(/^[a-z0-9]{10,40}$/);

/** The signed-in customer's own invitations. Editing arrives in Phase 5. */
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
}

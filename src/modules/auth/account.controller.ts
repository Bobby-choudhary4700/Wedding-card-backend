import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Res,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import type { PublicUser } from '../users/users.service.js';
import {
  changeEmailSchema,
  changePasswordSchema,
  confirmEmailChangeSchema,
  deleteAccountSchema,
  sessionIdParamSchema,
  updateProfileSchema,
  type ChangeEmailInput,
  type ChangePasswordInput,
  type DeleteAccountInput,
  type UpdateProfileInput,
} from './account.schemas.js';
import { AccountService, type DeviceSession } from './account.service.js';
import { AuthCookiesService } from './auth-cookies.service.js';
import { AUTH_ROUTE_LIMIT } from './auth.constants.js';
import type { AuthUser } from './auth.types.js';
import { CurrentUser, Public } from './decorators/auth.decorators.js';

/** The signed-in customer's own account. Nothing here takes a user id. */
@Controller('users/me')
export class AccountController {
  constructor(
    private readonly account: AccountService,
    private readonly cookies: AuthCookiesService,
  ) {}

  @Patch()
  async updateProfile(
    @CurrentUser() user: AuthUser,
    @Body({ schema: updateProfileSchema }) body: UpdateProfileInput,
  ): Promise<{ user: PublicUser }> {
    return { user: await this.account.updateProfile(user.id, body) };
  }

  /** Sends a confirmation link to the new address. */
  @Throttle({ default: AUTH_ROUTE_LIMIT })
  @Post('email')
  @HttpCode(HttpStatus.NO_CONTENT)
  requestEmailChange(
    @CurrentUser() user: AuthUser,
    @Body({ schema: changeEmailSchema }) body: ChangeEmailInput,
  ): Promise<void> {
    return this.account.requestEmailChange(user.id, body);
  }

  /** Public: the token proves the request, and the link may be opened signed out. */
  @Public()
  @Throttle({ default: AUTH_ROUTE_LIMIT })
  @Post('email/confirm')
  @HttpCode(HttpStatus.OK)
  async confirmEmailChange(
    @Body({ schema: confirmEmailChangeSchema }) body: { token: string },
  ): Promise<{ user: PublicUser }> {
    return { user: await this.account.confirmEmailChange(body.token) };
  }

  @Throttle({ default: AUTH_ROUTE_LIMIT })
  @Post('password')
  @HttpCode(HttpStatus.OK)
  async changePassword(
    @CurrentUser() user: AuthUser,
    @Body({ schema: changePasswordSchema }) body: ChangePasswordInput,
  ): Promise<{ user: PublicUser }> {
    return { user: await this.account.changePassword(user, body) };
  }

  @Get('sessions')
  async sessions(
    @CurrentUser() user: AuthUser,
  ): Promise<{ sessions: DeviceSession[] }> {
    return { sessions: await this.account.listSessions(user) };
  }

  @Delete('sessions/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  revokeSession(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: sessionIdParamSchema }) id: string,
  ): Promise<void> {
    return this.account.revokeSession(user, id);
  }

  @Post('sessions/revoke-others')
  @HttpCode(HttpStatus.OK)
  revokeOthers(@CurrentUser() user: AuthUser): Promise<{ count: number }> {
    return this.account.revokeOtherSessions(user);
  }

  /** Deletes the account, then signs this browser out. */
  @Throttle({ default: AUTH_ROUTE_LIMIT })
  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteAccount(
    @CurrentUser() user: AuthUser,
    @Body({ schema: deleteAccountSchema }) body: DeleteAccountInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.account.deleteSelf(user.id, body);
    this.cookies.clearSession(res);
  }
}

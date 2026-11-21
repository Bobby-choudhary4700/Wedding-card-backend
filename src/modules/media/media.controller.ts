import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth.types.js';
import { CurrentUser, Public } from '../auth/decorators/auth.decorators.js';
import { IMAGE_TYPES, MAX_UPLOAD_BYTES } from './media.constants.js';
import {
  MediaService,
  type ConfirmedMedia,
  type UploadTicket,
} from './media.service.js';

const idParam = z.string().regex(/^[a-z0-9]{10,40}$/);

const createUploadSchema = z.object({
  invitationId: idParam,
  contentType: z.enum(Object.keys(IMAGE_TYPES) as [keyof typeof IMAGE_TYPES]),
  size: z
    .number()
    .int()
    .min(1)
    .max(
      MAX_UPLOAD_BYTES,
      `Photos must be under ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`,
    ),
});

@Controller('media')
export class MediaController {
  constructor(private readonly media: MediaService) {}

  /** Step 1: get a short-lived URL to upload one photo to. */
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Post('uploads')
  createUpload(
    @CurrentUser() user: AuthUser,
    @Body({ schema: createUploadSchema })
    body: z.infer<typeof createUploadSchema>,
  ): Promise<UploadTicket> {
    return this.media.createUpload(user.id, body);
  }

  /** Step 3: after the PUT, confirm. Returns the photo's public URL. */
  @Post(':id/confirm')
  @HttpCode(HttpStatus.OK)
  confirm(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: idParam }) id: string,
  ): Promise<ConfirmedMedia> {
    return this.media.confirm(user.id, id);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: idParam }) id: string,
  ): Promise<void> {
    return this.media.remove(user.id, id);
  }

  // ── Development only (when R2 isn't configured) ──────────────────────

  /** Step 2 in development: the local stand-in for a PUT to an R2 presigned URL. */
  @Public()
  @Put('local/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  receiveLocal(
    @Param('id', { schema: idParam }) id: string,
    @Query('token') token: string | undefined,
    @Headers('content-type') contentType: string | undefined,
    @Req() req: Request,
  ): Promise<void> {
    return this.media.receiveLocalUpload(id, token, contentType, req);
  }

  @Public()
  @Get('files/*key')
  async serveLocal(
    @Param('key') key: string | string[],
    @Res() res: Response,
  ): Promise<void> {
    const joined = Array.isArray(key) ? key.join('/') : key;
    const { stream, media } = await this.media.openLocalFile(joined);
    res.setHeader('Content-Type', media.mimeType);
    res.setHeader('Content-Length', String(media.sizeBytes));
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  }
}

import {
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  type RawBodyRequest,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import { Public } from '../auth/decorators/auth.decorators.js';
import { OrdersService } from './orders.service.js';

/**
 * Razorpay → us. Register this URL in Razorpay Dashboard → Webhooks with the
 * events payment.captured, order.paid, payment.failed, refund.created,
 * refund.processed and refund.failed:
 *   https://<api host>/v1/webhooks/razorpay
 * The signature is checked against the raw body (rawBody: true in main.ts).
 */
@Public()
@SkipThrottle()
@Controller('webhooks')
export class WebhooksController {
  constructor(private readonly orders: OrdersService) {}

  @Post('razorpay')
  @HttpCode(HttpStatus.OK)
  async razorpay(
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-razorpay-signature') signature: string | undefined,
    @Headers('x-razorpay-event-id') eventId: string | undefined,
  ): Promise<{ received: true; result: string }> {
    const result = await this.orders.handleWebhook({
      rawBody: req.rawBody,
      signature,
      eventId,
    });
    return { received: true, result };
  }
}

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { AuthUser } from '../auth/auth.types.js';
import { CurrentUser } from '../auth/decorators/auth.decorators.js';
import {
  createOrderSchema,
  orderIdParamSchema,
  verifyPaymentSchema,
  type CreateOrderInput,
  type VerifyPaymentInput,
} from './orders.schemas.js';
import {
  OrdersService,
  type CheckoutSession,
  type OrderDetail,
  type OrderSummary,
} from './orders.service.js';

@Controller('orders')
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  /** Starts checkout for a design: returns what Razorpay Checkout.js needs. */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post()
  create(
    @CurrentUser() user: AuthUser,
    @Body({ schema: createOrderSchema }) body: CreateOrderInput,
  ): Promise<CheckoutSession> {
    return this.orders.createCheckout(user.id, body.templateSlug);
  }

  /** Called with Checkout's success response; creates the invitation. */
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('verify')
  @HttpCode(HttpStatus.OK)
  verify(
    @CurrentUser() user: AuthUser,
    @Body({ schema: verifyPaymentSchema }) body: VerifyPaymentInput,
  ) {
    return this.orders.verifyPayment(user.id, body);
  }

  @Get()
  list(@CurrentUser() user: AuthUser): Promise<OrderSummary[]> {
    return this.orders.listForUser(user.id);
  }

  @Get(':id')
  get(
    @CurrentUser() user: AuthUser,
    @Param('id', { schema: orderIdParamSchema }) id: string,
  ): Promise<OrderDetail> {
    return this.orders.getForUser(user.id, id);
  }
}

import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomToken } from '../../common/crypto.js';
import type { Env } from '../../config/env.schema.js';
import type { Order, Template } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { InvitationsService } from '../invitations/invitations.service.js';
import { MailService } from '../mail/mail.service.js';
import {
  PaymentGateway,
  paymentsUnavailable,
} from '../payments/razorpay.gateway.js';
import {
  isValidPaymentSignature,
  isValidWebhookSignature,
} from '../payments/signatures.js';
import {
  webhookPayloadSchema,
  type VerifyPaymentInput,
} from './orders.schemas.js';

/** An unpaid order for the same design is reused for this long (no new Razorpay order on every retry). */
const REUSE_WINDOW_MS = 30 * 60 * 1000;

export interface CheckoutSession {
  orderId: string;
  razorpayOrderId: string;
  amountInPaise: number;
  currency: string;
  /** Public Razorpay key for Checkout.js. */
  keyId: string;
  template: { slug: string; name: string };
  prefill: { name: string; email: string };
}

export interface OrderSummary {
  id: string;
  status: Order['status'];
  amountInPaise: number;
  currency: string;
  createdAt: string;
  paidAt: string | null;
  template: { slug: string; name: string };
  invitationId: string | null;
}

type OrderWithTemplate = Order & { template: Template };

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: PaymentGateway,
    private readonly invitations: InvitationsService,
    private readonly mail: MailService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** Starts (or resumes) checkout for one design. The price comes from the database. */
  async createCheckout(
    userId: string,
    templateSlug: string,
  ): Promise<CheckoutSession> {
    const template = await this.prisma.template.findFirst({
      where: { slug: templateSlug, isActive: true },
    });
    if (!template) {
      throw new NotFoundException({
        code: 'TEMPLATE_NOT_FOUND',
        message: 'This design is no longer available',
      });
    }
    if (!this.gateway.isEnabled) throw paymentsUnavailable();

    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
    });

    let order = await this.prisma.order.findFirst({
      where: {
        userId,
        templateId: template.id,
        status: 'CREATED',
        amountInPaise: template.priceInPaise,
        createdAt: { gt: new Date(Date.now() - REUSE_WINDOW_MS) },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!order) {
      const gatewayOrder = await this.gateway.createOrder({
        amountInPaise: template.priceInPaise,
        currency: 'INR',
        receipt: `wc_${randomToken(12)}`,
        notes: { userId, template: template.slug },
      });
      order = await this.prisma.order.create({
        data: {
          userId,
          templateId: template.id,
          amountInPaise: template.priceInPaise,
          currency: 'INR',
          razorpayOrderId: gatewayOrder.id,
        },
      });
    }

    return {
      orderId: order.id,
      razorpayOrderId: order.razorpayOrderId,
      amountInPaise: order.amountInPaise,
      currency: order.currency,
      keyId: this.gateway.keyId,
      template: { slug: template.slug, name: template.name },
      prefill: { name: user.name, email: user.email },
    };
  }

  /**
   * Called by the browser after Checkout succeeds. The signature proves
   * Razorpay accepted this payment for this order. Safe to call repeatedly.
   */
  async verifyPayment(
    userId: string,
    input: VerifyPaymentInput,
  ): Promise<{ orderId: string; status: 'PAID'; invitationId: string }> {
    const order = await this.prisma.order.findUnique({
      where: { razorpayOrderId: input.razorpayOrderId },
      include: { template: true },
    });
    if (!order || order.userId !== userId) throw orderNotFound();

    const keySecret = this.config.get('RAZORPAY_KEY_SECRET', { infer: true });
    if (!keySecret) throw paymentsUnavailable();

    const valid = isValidPaymentSignature({
      razorpayOrderId: input.razorpayOrderId,
      razorpayPaymentId: input.razorpayPaymentId,
      signature: input.razorpaySignature,
      keySecret,
    });
    if (!valid) {
      this.logger.warn(`Invalid payment signature for order ${order.id}`);
      throw new BadRequestException({
        code: 'INVALID_SIGNATURE',
        message: 'We could not verify this payment',
      });
    }

    const { invitationId } = await this.fulfil(order, input.razorpayPaymentId);
    return { orderId: order.id, status: 'PAID', invitationId };
  }

  /**
   * Razorpay webhook: the backup path for when the browser closes before
   * verify runs. Returns a short status string for logging and tests.
   */
  async handleWebhook(params: {
    rawBody: Buffer | undefined;
    signature: string | undefined;
    eventId: string | undefined;
  }): Promise<string> {
    const secret = this.config.get('RAZORPAY_WEBHOOK_SECRET', { infer: true });
    // 503 makes Razorpay retry later, after the secret is configured.
    if (!secret) throw paymentsUnavailable();
    if (
      !params.rawBody ||
      !params.signature ||
      !isValidWebhookSignature({
        rawBody: params.rawBody,
        signature: params.signature,
        webhookSecret: secret,
      })
    ) {
      throw new BadRequestException({
        code: 'INVALID_SIGNATURE',
        message: 'Invalid webhook signature',
      });
    }

    if (params.eventId) {
      const seen = await this.prisma.webhookEvent.findUnique({
        where: { id: params.eventId },
      });
      if (seen) return 'duplicate';
    }

    let body: unknown;
    try {
      body = JSON.parse(params.rawBody.toString('utf8'));
    } catch {
      return 'ignored';
    }
    const parsed = webhookPayloadSchema.safeParse(body);
    if (!parsed.success) {
      this.logger.warn('Ignoring webhook with an unexpected payload shape');
      return 'ignored';
    }
    const { event, payload } = parsed.data;
    const result = await this.processWebhookEvent(
      event,
      payload.payment?.entity,
    );

    if (params.eventId) {
      // Recorded after processing, so a crash mid-way lets Razorpay's retry
      // try again. Fulfilment is idempotent, so a replay is harmless.
      await this.prisma.webhookEvent.upsert({
        where: { id: params.eventId },
        create: { id: params.eventId, type: event },
        update: {},
      });
    }
    return result;
  }

  async listForUser(userId: string): Promise<OrderSummary[]> {
    const rows = await this.prisma.order.findMany({
      where: { userId },
      include: summaryInclude,
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return rows.map(toOrderSummary);
  }

  async getForUser(userId: string, orderId: string): Promise<OrderSummary> {
    const row = await this.prisma.order.findFirst({
      where: { id: orderId, userId },
      include: summaryInclude,
    });
    if (!row) throw orderNotFound();
    return toOrderSummary(row);
  }

  private async processWebhookEvent(
    event: string,
    payment:
      | {
          id: string;
          order_id?: string | null;
          amount: number;
          currency: string;
        }
      | undefined,
  ): Promise<string> {
    if (event === 'payment.failed') {
      this.logger.log(
        `Payment ${payment?.id ?? '?'} failed (the customer can retry)`,
      );
      return 'noted';
    }
    if (event !== 'payment.captured' && event !== 'order.paid')
      return 'ignored';
    if (!payment?.order_id) return 'ignored';

    const order = await this.prisma.order.findUnique({
      where: { razorpayOrderId: payment.order_id },
      include: { template: true },
    });
    if (!order) {
      this.logger.warn(`Webhook for unknown order ${payment.order_id}`);
      return 'unknown-order';
    }
    if (
      payment.amount !== order.amountInPaise ||
      payment.currency !== order.currency
    ) {
      this.logger.error(
        `Amount mismatch on order ${order.id}: paid ${payment.amount} ${payment.currency}, expected ${order.amountInPaise} ${order.currency}`,
      );
      return 'amount-mismatch';
    }
    const { newlyPaid } = await this.fulfil(order, payment.id);
    return newlyPaid ? 'fulfilled' : 'already-paid';
  }

  /**
   * Marks the order paid and creates its invitation, exactly once. The
   * conditional update locks the row, so concurrent callers (verify plus
   * webhook, or a double click) wait, then see it's already PAID and just
   * return the invitation.
   */
  private async fulfil(
    order: OrderWithTemplate,
    razorpayPaymentId: string,
  ): Promise<{ invitationId: string; newlyPaid: boolean }> {
    const result = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.order.updateMany({
        where: { id: order.id, status: 'CREATED' },
        data: { status: 'PAID', razorpayPaymentId, paidAt: new Date() },
      });
      if (count === 1) {
        const invitation = await this.invitations.createForOrder(tx, {
          userId: order.userId,
          orderId: order.id,
          template: order.template,
        });
        return { invitationId: invitation.id, newlyPaid: true };
      }
      const existing = await tx.invitation.findUnique({
        where: { orderId: order.id },
        select: { id: true },
      });
      if (existing) return { invitationId: existing.id, newlyPaid: false };
      // Paid but no invitation: shouldn't happen (same transaction), but heal it.
      const invitation = await this.invitations.createForOrder(tx, {
        userId: order.userId,
        orderId: order.id,
        template: order.template,
      });
      return { invitationId: invitation.id, newlyPaid: false };
    });

    if (result.newlyPaid) {
      this.logger.log(`Order ${order.id} paid (${razorpayPaymentId})`);
      void this.sendConfirmation(order, razorpayPaymentId, result.invitationId);
    }
    return result;
  }

  private async sendConfirmation(
    order: OrderWithTemplate,
    paymentId: string,
    invitationId: string,
  ): Promise<void> {
    try {
      const user = await this.prisma.user.findUniqueOrThrow({
        where: { id: order.userId },
      });
      await this.mail.sendOrderConfirmation(user.email, user.name, {
        templateName: order.template.name,
        amountInPaise: order.amountInPaise,
        paymentId,
        invitationId,
      });
    } catch (error) {
      this.logger.error(
        `Could not send the confirmation for order ${order.id}: ${(error as Error).message}`,
      );
    }
  }
}

const summaryInclude = {
  template: { select: { slug: true, name: true } },
  invitation: { select: { id: true } },
} as const;

function toOrderSummary(
  o: Order & {
    template: { slug: string; name: string };
    invitation: { id: string } | null;
  },
): OrderSummary {
  return {
    id: o.id,
    status: o.status,
    amountInPaise: o.amountInPaise,
    currency: o.currency,
    createdAt: o.createdAt.toISOString(),
    paidAt: o.paidAt?.toISOString() ?? null,
    template: o.template,
    invitationId: o.invitation?.id ?? null,
  };
}

function orderNotFound() {
  return new NotFoundException({
    code: 'ORDER_NOT_FOUND',
    message: 'Order not found',
  });
}

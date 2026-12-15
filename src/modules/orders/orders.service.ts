import {
  BadRequestException,
  ConflictException,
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
import { AdminAuditService } from '../audit/admin-audit.service.js';
import { MailService } from '../mail/mail.service.js';
import { MediaService } from '../media/media.service.js';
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
  type WebhookPayload,
} from './orders.schemas.js';
import {
  describePaymentMethod,
  financialYearOf,
  formatReceiptNumber,
} from './receipts.js';
import { effectivePrice } from '../templates/pricing.js';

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
  /** `contact` is the account's phone number (+91…), when it has one. */
  prefill: { name: string; email: string; contact?: string };
}

export interface OrderSummary {
  id: string;
  status: Order['status'];
  amountInPaise: number;
  /** Set when a discount applied: the usual price and the percentage off. */
  listPriceInPaise: number | null;
  discountPercent: number | null;
  currency: string;
  createdAt: string;
  paidAt: string | null;
  refundedAt: string | null;
  template: { slug: string; name: string };
  invitationId: string | null;
  /** Set once paid, e.g. "WC-2026-27-000123". */
  receiptNumber: string | null;
  /** e.g. "UPI" or "Card · Visa •••• 1111"; null if unknown. */
  paymentMethod: string | null;
}

/** One order with what its receipt shows. */
export interface OrderDetail extends OrderSummary {
  razorpayPaymentId: string | null;
  customer: { name: string; email: string; phone: string | null };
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
    private readonly media: MediaService,
    private readonly config: ConfigService<Env, true>,
    private readonly audit: AdminAuditService,
  ) {}

  /**
   * Starts (or resumes) checkout for one design. The price comes from the
   * database, after any discount that's on right now (effectivePrice).
   */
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

    const price = effectivePrice(template);
    let order = await this.prisma.order.findFirst({
      where: {
        userId,
        templateId: template.id,
        status: 'CREATED',
        amountInPaise: price.amountInPaise,
        createdAt: { gt: new Date(Date.now() - REUSE_WINDOW_MS) },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!order) {
      const gatewayOrder = await this.gateway.createOrder({
        amountInPaise: price.amountInPaise,
        currency: 'INR',
        receipt: `wc_${randomToken(12)}`,
        notes: { userId, template: template.slug },
      });
      order = await this.prisma.order.create({
        data: {
          userId,
          templateId: template.id,
          amountInPaise: price.amountInPaise,
          listPriceInPaise: price.discount?.listPriceInPaise ?? null,
          discountPercent: price.discount?.percent ?? null,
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
      prefill: {
        name: user.name,
        email: user.email,
        ...(user.phone && { contact: `+91${user.phone}` }),
      },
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
    const result = event.startsWith('refund.')
      ? await this.processRefundEvent(event, payload)
      : await this.processWebhookEvent(event, payload.payment?.entity);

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

  async getForUser(userId: string, orderId: string): Promise<OrderDetail> {
    const row = await this.prisma.order.findFirst({
      where: { id: orderId, userId },
      include: {
        ...summaryInclude,
        user: { select: { name: true, email: true, phone: true } },
      },
    });
    if (!row) throw orderNotFound();
    return {
      ...toOrderSummary(row),
      razorpayPaymentId: row.razorpayPaymentId,
      customer: row.user,
    };
  }

  /**
   * Fully refunds a paid order (admin action). Razorpay is asked first, with
   * the order id as the idempotency key, so retries and double clicks create
   * one refund at most. Calling it for an already-refunded order is a no-op.
   */
  async refund(orderId: string, adminId: string): Promise<OrderSummary> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { template: true },
    });
    if (!order) throw orderNotFound();
    if (order.status !== 'REFUNDED') {
      if (order.status !== 'PAID' || !order.razorpayPaymentId) {
        throw new ConflictException({
          code: 'ORDER_NOT_REFUNDABLE',
          message: 'Only paid orders can be refunded',
        });
      }
      const refund = await this.gateway.refundPayment({
        paymentId: order.razorpayPaymentId,
        amountInPaise: order.amountInPaise,
        idempotencyKey: `wc-refund-${order.id}`,
        notes: { orderId: order.id, refundedBy: adminId },
      });
      await this.completeRefund(order, refund.id, adminId);
    }
    return this.getSummary(order.id);
  }

  /**
   * Refund webhooks. Ours arrive too (and are no-ops by then); the point is
   * refunds made in the Razorpay dashboard, and automatic refunds, which
   * should end the same way as an admin refund here.
   */
  private async processRefundEvent(
    event: string,
    payload: WebhookPayload,
  ): Promise<string> {
    const payment = payload.payment?.entity;
    const refund = payload.refund?.entity;
    if (!payment?.order_id || !refund) return 'ignored';

    const order = await this.prisma.order.findUnique({
      where: { razorpayOrderId: payment.order_id },
      include: { template: true },
    });
    if (!order) return 'unknown-order';

    if (event === 'refund.failed') {
      this.logger.error(
        `Refund ${refund.id} FAILED for order ${order.id}; refund it again from the Razorpay dashboard`,
        { orderId: order.id, refundId: refund.id },
      );
      return 'refund-failed';
    }
    if (event !== 'refund.created' && event !== 'refund.processed')
      return 'ignored';

    const fullyRefunded =
      payment.refund_status === 'full' ||
      (payment.amount_refunded ?? 0) >= order.amountInPaise;
    if (!fullyRefunded) {
      this.logger.warn(
        `Partial refund ${refund.id} on order ${order.id}: the invitation stays`,
        { orderId: order.id, refundId: refund.id },
      );
      return 'partial-refund';
    }
    if (order.status === 'CREATED') return 'not-paid';
    const { newlyRefunded } = await this.completeRefund(order, refund.id, null);
    return newlyRefunded ? 'refunded' : 'already-refunded';
  }

  /**
   * The only place an order becomes REFUNDED: marks it, and deletes its
   * invitation and photos, exactly once. As in fulfil(), the conditional
   * update makes concurrent callers (admin + webhook) safe.
   */
  private async completeRefund(
    order: OrderWithTemplate,
    razorpayRefundId: string,
    adminId: string | null,
  ): Promise<{ newlyRefunded: boolean }> {
    const result = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.order.updateMany({
        where: { id: order.id, status: 'PAID' },
        data: {
          status: 'REFUNDED',
          refundedAt: new Date(),
          razorpayRefundId,
          refundedById: adminId,
        },
      });
      if (count === 0) return { newlyRefunded: false, keys: [] as string[] };
      if (adminId) {
        await this.audit.record(
          {
            adminId,
            action: 'order.refund',
            targetType: 'ORDER',
            targetId: order.id,
            details: {
              amountInPaise: order.amountInPaise,
              refundId: razorpayRefundId,
            },
          },
          tx,
        );
      }
      const invitation = await tx.invitation.findUnique({
        where: { orderId: order.id },
        select: { id: true, media: { select: { key: true } } },
      });
      if (invitation) {
        // Media rows go with it (onDelete: Cascade); files are deleted below.
        await tx.invitation.delete({ where: { id: invitation.id } });
      }
      return {
        newlyRefunded: true,
        keys: invitation?.media.map((m) => m.key) ?? [],
      };
    });

    if (result.newlyRefunded) {
      this.logger.log(`Order ${order.id} refunded (${razorpayRefundId})`, {
        orderId: order.id,
        refundId: razorpayRefundId,
        adminId,
      });
      await this.media.deleteFiles(result.keys);
      void this.sendRefundNotice(order, razorpayRefundId);
    }
    return { newlyRefunded: result.newlyRefunded };
  }

  private async sendRefundNotice(
    order: OrderWithTemplate,
    refundId: string,
  ): Promise<void> {
    try {
      const user = await this.prisma.user.findUniqueOrThrow({
        where: { id: order.userId },
      });
      if (user.deletedAt) return;
      await this.mail.sendRefundNotice(user.email, user.name, {
        templateName: order.template.name,
        amountInPaise: order.amountInPaise,
        refundId,
      });
    } catch (error) {
      this.logger.error(
        `Could not send the refund notice for order ${order.id}: ${(error as Error).message}`,
      );
    }
  }

  private async getSummary(orderId: string): Promise<OrderSummary> {
    const row = await this.prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      include: summaryInclude,
    });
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
      const paidAt = new Date();
      const { count } = await tx.order.updateMany({
        where: { id: order.id, status: 'CREATED' },
        data: { status: 'PAID', razorpayPaymentId, paidAt },
      });
      if (count === 1) {
        // The next receipt number of this financial year. The upsert is one
        // INSERT … ON CONFLICT DO UPDATE, which locks the counter row until
        // this transaction ends, so concurrent payments get distinct numbers
        // and a rolled-back payment leaves no gap.
        const period = financialYearOf(paidAt);
        const counter = await tx.receiptCounter.upsert({
          where: { period },
          create: { period, last: 1 },
          update: { last: { increment: 1 } },
        });
        await tx.order.update({
          where: { id: order.id },
          data: { receiptNumber: formatReceiptNumber(period, counter.last) },
        });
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
      void this.recordPaymentMethod(order.id, razorpayPaymentId);
    }
    return result;
  }

  /** Best effort, after the payment: the receipt shows "—" if this fails. */
  private async recordPaymentMethod(
    orderId: string,
    paymentId: string,
  ): Promise<void> {
    try {
      const payment = await this.gateway.fetchPayment(paymentId);
      const paymentMethod = payment ? describePaymentMethod(payment) : null;
      if (paymentMethod) {
        await this.prisma.order.update({
          where: { id: orderId },
          data: { paymentMethod },
        });
      }
    } catch (error) {
      this.logger.warn(
        `Could not record the payment method of order ${orderId}: ${(error as Error).message}`,
      );
    }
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
        orderId: order.id,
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
    listPriceInPaise: o.listPriceInPaise,
    discountPercent: o.discountPercent,
    currency: o.currency,
    createdAt: o.createdAt.toISOString(),
    paidAt: o.paidAt?.toISOString() ?? null,
    refundedAt: o.refundedAt?.toISOString() ?? null,
    template: o.template,
    invitationId: o.invitation?.id ?? null,
    receiptNumber: o.receiptNumber,
    paymentMethod: o.paymentMethod,
  };
}

function orderNotFound() {
  return new NotFoundException({
    code: 'ORDER_NOT_FOUND',
    message: 'Order not found',
  });
}

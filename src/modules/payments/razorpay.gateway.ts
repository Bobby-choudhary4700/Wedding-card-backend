import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import type { Env } from '../../config/env.schema.js';

export interface CreateGatewayOrder {
  amountInPaise: number;
  currency: 'INR';
  /** Our reference, max 40 chars. Shows in the Razorpay dashboard. */
  receipt: string;
  notes: Record<string, string>;
}

export interface GatewayOrder {
  id: string;
}

export interface CreateGatewayRefund {
  paymentId: string;
  amountInPaise: number;
  /**
   * Sent as X-Refund-Idempotency. Razorpay creates at most one refund per
   * key, so a retry or a double click can never refund twice.
   */
  idempotencyKey: string;
  notes: Record<string, string>;
}

/** The parts of a Razorpay payment we describe on receipts. */
export interface GatewayPayment {
  method?: string | null;
  bank?: string | null;
  wallet?: string | null;
  card?: { network?: string | null; last4?: string | null } | null;
}

export interface GatewayRefund {
  id: string;
  /** "pending" or "processed" (Razorpay's final state). */
  status: string;
}

/**
 * The calls we make to Razorpay's API. It's an injectable token, so the
 * e2e tests can swap in a fake gateway and the whole payment flow runs offline.
 */
export abstract class PaymentGateway {
  abstract get isEnabled(): boolean;
  /** Public key for Checkout.js. */
  abstract get keyId(): string;
  abstract createOrder(input: CreateGatewayOrder): Promise<GatewayOrder>;
  abstract refundPayment(input: CreateGatewayRefund): Promise<GatewayRefund>;
  /** How a payment was made, for receipts. Null if Razorpay can't be asked. */
  abstract fetchPayment(paymentId: string): Promise<GatewayPayment | null>;
}

const orderResponseSchema = z.object({ id: z.string().startsWith('order_') });
const refundResponseSchema = z.object({
  id: z.string().startsWith('rfnd_'),
  status: z.string(),
});
const paymentResponseSchema = z.object({
  method: z.string().nullish(),
  bank: z.string().nullish(),
  wallet: z.string().nullish(),
  card: z
    .object({ network: z.string().nullish(), last4: z.string().nullish() })
    .nullish(),
});
const errorResponseSchema = z.object({
  error: z.object({ description: z.string().optional() }),
});

/**
 * Razorpay's REST API over fetch (two endpoints, so no SDK dependency).
 * https://razorpay.com/docs/api/orders/create/
 * https://razorpay.com/docs/api/refunds/create-normal/
 */
@Injectable()
export class RazorpayGateway extends PaymentGateway {
  private readonly logger = new Logger(RazorpayGateway.name);
  private readonly id?: string;
  private readonly secret?: string;

  constructor(config: ConfigService<Env, true>) {
    super();
    this.id = config.get('RAZORPAY_KEY_ID', { infer: true });
    this.secret = config.get('RAZORPAY_KEY_SECRET', { infer: true });
    if (!this.isEnabled) {
      this.logger.warn('Razorpay is not configured: checkout is disabled.');
    }
  }

  get isEnabled(): boolean {
    return Boolean(this.id && this.secret);
  }

  get keyId(): string {
    return this.id ?? '';
  }

  async createOrder(input: CreateGatewayOrder): Promise<GatewayOrder> {
    if (!this.isEnabled) throw paymentsUnavailable();
    let res: Response;
    try {
      res = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: this.authorization(),
        },
        body: JSON.stringify({
          amount: input.amountInPaise,
          currency: input.currency,
          receipt: input.receipt,
          notes: input.notes,
        }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      this.logger.error(`Razorpay unreachable: ${(error as Error).message}`);
      throw paymentsUnavailable();
    }
    if (!res.ok) {
      // The body may describe the error, but never contains our secret.
      this.logger.error(
        `Razorpay order creation failed: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`,
      );
      throw paymentsUnavailable();
    }
    return orderResponseSchema.parse(await res.json());
  }

  /** A full, normal-speed refund (5 to 7 working days for the customer). */
  async refundPayment(input: CreateGatewayRefund): Promise<GatewayRefund> {
    if (!this.isEnabled) throw paymentsUnavailable();
    let res: Response;
    try {
      res = await fetch(
        `https://api.razorpay.com/v1/payments/${encodeURIComponent(input.paymentId)}/refund`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: this.authorization(),
            'x-refund-idempotency': input.idempotencyKey,
          },
          body: JSON.stringify({
            amount: input.amountInPaise,
            speed: 'normal',
            notes: input.notes,
          }),
          signal: AbortSignal.timeout(15_000),
        },
      );
    } catch (error) {
      this.logger.error(`Razorpay unreachable: ${(error as Error).message}`);
      throw paymentsUnavailable();
    }
    if (res.status === 400) {
      // Razorpay refused, e.g. "The payment has been fully refunded already."
      // Its description is safe and useful to show the admin.
      const parsed = errorResponseSchema.safeParse(
        await res.json().catch(() => null),
      );
      const reason = parsed.data?.error.description ?? 'Refund rejected';
      this.logger.warn(
        `Razorpay refused refund of ${input.paymentId}: ${reason}`,
      );
      throw new BadRequestException({
        code: 'REFUND_REJECTED',
        message: `Razorpay refused the refund: ${reason}`,
      });
    }
    if (!res.ok) {
      // 409 means the same refund is still being processed: retrying is safe.
      this.logger.error(
        `Razorpay refund failed: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`,
      );
      throw paymentsUnavailable();
    }
    return refundResponseSchema.parse(await res.json());
  }

  /**
   * https://razorpay.com/docs/api/payments/fetch-with-id/ (with the card
   * expanded for its network and last four digits). Best effort: a failure
   * returns null and the receipt shows no payment method.
   */
  async fetchPayment(paymentId: string): Promise<GatewayPayment | null> {
    if (!this.isEnabled) return null;
    try {
      const res = await fetch(
        `https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}?expand[]=card`,
        {
          headers: { authorization: this.authorization() },
          signal: AbortSignal.timeout(10_000),
        },
      );
      if (!res.ok) {
        this.logger.warn(
          `Could not fetch payment ${paymentId}: HTTP ${res.status}`,
        );
        return null;
      }
      const parsed = paymentResponseSchema.safeParse(await res.json());
      return parsed.success ? parsed.data : null;
    } catch (error) {
      this.logger.warn(
        `Could not fetch payment ${paymentId}: ${(error as Error).message}`,
      );
      return null;
    }
  }

  private authorization(): string {
    return `Basic ${Buffer.from(`${this.id}:${this.secret}`).toString('base64')}`;
  }
}

export function paymentsUnavailable() {
  return new ServiceUnavailableException({
    code: 'PAYMENTS_UNAVAILABLE',
    message: 'Payments are temporarily unavailable. Please try again shortly.',
  });
}

import {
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

/**
 * The one call we make to Razorpay's API. It's an injectable token, so the
 * e2e tests can swap in a fake gateway and the whole payment flow runs offline.
 */
export abstract class PaymentGateway {
  abstract get isEnabled(): boolean;
  /** Public key for Checkout.js. */
  abstract get keyId(): string;
  abstract createOrder(input: CreateGatewayOrder): Promise<GatewayOrder>;
}

const orderResponseSchema = z.object({ id: z.string().startsWith('order_') });

/**
 * Razorpay Orders API over fetch: one endpoint, so no SDK dependency.
 * https://razorpay.com/docs/api/orders/create/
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
          authorization: `Basic ${Buffer.from(`${this.id}:${this.secret}`).toString('base64')}`,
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
}

export function paymentsUnavailable() {
  return new ServiceUnavailableException({
    code: 'PAYMENTS_UNAVAILABLE',
    message: 'Payments are temporarily unavailable. Please try again shortly.',
  });
}

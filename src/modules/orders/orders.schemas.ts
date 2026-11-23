import { z } from 'zod';

/** Only the template is chosen by the client. The price always comes from the database. */
export const createOrderSchema = z.object({
  templateSlug: z
    .string()
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
    .max(80),
});
export type CreateOrderInput = z.infer<typeof createOrderSchema>;

/** What Razorpay Checkout hands to its success handler. */
export const verifyPaymentSchema = z.object({
  razorpayOrderId: z.string().regex(/^order_\w{6,40}$/),
  razorpayPaymentId: z.string().regex(/^pay_\w{6,40}$/),
  razorpaySignature: z.string().regex(/^[a-f0-9]{64}$/),
});
export type VerifyPaymentInput = z.infer<typeof verifyPaymentSchema>;

export const orderIdParamSchema = z.string().regex(/^[a-z0-9]{10,40}$/);

/** The parts of a Razorpay webhook we use; everything else is ignored. */
export const webhookPayloadSchema = z.object({
  event: z.string(),
  payload: z
    .object({
      payment: z
        .object({
          entity: z.object({
            id: z.string(),
            order_id: z.string().nullable().optional(),
            amount: z.number(),
            currency: z.string(),
            status: z.string(),
            amount_refunded: z.number().optional(),
            /** null, "partial" or "full" */
            refund_status: z.string().nullable().optional(),
          }),
        })
        .optional(),
      refund: z
        .object({
          entity: z.object({
            id: z.string(),
            payment_id: z.string(),
            amount: z.number(),
            status: z.string(),
          }),
        })
        .optional(),
    })
    .default({}),
});
export type WebhookPayload = z.infer<typeof webhookPayloadSchema>['payload'];

import { z } from 'zod';
import { TEMPLATE_CATEGORIES } from '../templates/template-categories.js';

export const adminIdParamSchema = z.string().regex(/^[a-z0-9]{10,40}$/);

const page = z.coerce.number().int().min(1).max(10_000).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(25);
const search = z
  .string()
  .trim()
  .max(100)
  .optional()
  .transform((v) => (v ? v : undefined));

/**
 * `completed` (the default) is paid plus refunded orders; `abandoned` is
 * checkouts that were started but never paid.
 */
export const ORDER_FILTERS = [
  'completed',
  'paid',
  'refunded',
  'abandoned',
  'all',
] as const;

export const listOrdersQuerySchema = z.object({
  status: z.enum(ORDER_FILTERS).default('completed'),
  q: search,
  page,
  pageSize,
});
export type ListOrdersQuery = z.infer<typeof listOrdersQuerySchema>;

export const listUsersQuerySchema = z.object({
  q: search,
  page,
  pageSize,
});
export type ListUsersQuery = z.infer<typeof listUsersQuerySchema>;

const categorySlugs = TEMPLATE_CATEGORIES.map((c) => c.slug) as [
  string,
  ...string[],
];

/** Catalog fields an admin may change. Schema and sample data belong to the code. */
export const updateTemplateSchema = z
  .strictObject({
    name: z.string().trim().min(2).max(80),
    description: z.string().trim().min(10).max(600),
    category: z.enum(categorySlugs),
    tags: z
      .array(
        z
          .string()
          .trim()
          .toLowerCase()
          .regex(
            /^[a-z0-9][a-z0-9 -]{0,29}$/,
            'letters, numbers, spaces and hyphens',
          ),
      )
      .max(12),
    /** ₹1 to ₹1,00,000. Whole paise only. */
    priceInPaise: z.number().int().min(100).max(10_000_000),
    isActive: z.boolean(),
    sortOrder: z.number().int().min(-1000).max(1000),
    seoTitle: z.string().trim().max(70).nullable(),
    seoDescription: z.string().trim().max(160).nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateTemplateInput = z.infer<typeof updateTemplateSchema>;

import { z } from 'zod';
import { CATEGORY_SLUGS } from './template-categories.js';

export const TEMPLATE_SORTS = [
  'featured',
  'newest',
  'price-asc',
  'price-desc',
] as const;

export const listTemplatesQuerySchema = z.object({
  category: z.enum(CATEGORY_SLUGS).optional(),
  q: z.string().trim().max(80).optional(),
  sort: z.enum(TEMPLATE_SORTS).default('featured'),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(48).default(24),
});
export type ListTemplatesQuery = z.infer<typeof listTemplatesQuerySchema>;

export const templateSlugParamSchema = z
  .string()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  .max(80);

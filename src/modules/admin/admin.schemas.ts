import { z } from 'zod';
import { TEMPLATE_CATEGORIES } from '../templates/template-categories.js';
import { MAX_HTML_BYTES } from '../templates/template-html.js';
import { templateSlugSchema } from '../templates/template-manifest.js';
import { MAX_DISCOUNT_PERCENT } from '../templates/pricing.js';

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

/**
 * `active`: not suspended or deleted. `unverified`: email not confirmed (and
 * not deleted). `admins`: the ADMIN role. `all` includes deleted accounts.
 */
export const USER_FILTERS = [
  'all',
  'active',
  'suspended',
  'unverified',
  'deleted',
  'admins',
] as const;
export type UserFilter = (typeof USER_FILTERS)[number];

export const USER_SORTS = ['joined', 'lastSeen', 'spent'] as const;

const userListFilters = {
  status: z.enum(USER_FILTERS).default('all'),
  sort: z.enum(USER_SORTS).default('joined'),
  q: search,
};

export const listUsersQuerySchema = z.object({
  ...userListFilters,
  page,
  pageSize,
});
export type ListUsersQuery = z.infer<typeof listUsersQuerySchema>;

/** The CSV has every matching row, so no paging. */
export const exportUsersQuerySchema = z.object(userListFilters);
export type ExportUsersQuery = z.infer<typeof exportUsersQuerySchema>;

export const suspendUserSchema = z.strictObject({
  /** Shown to the customer in the suspension email. */
  reason: z
    .string()
    .trim()
    .min(3, 'Give a reason (the customer sees it)')
    .max(500),
  /** Also disable their live links (reason ACCOUNT_SUSPENDED). */
  takeLinksOffline: z.boolean().default(false),
});
export type SuspendUserInput = z.infer<typeof suspendUserSchema>;

/**
 * `live`: published and not disabled (guests can open it). `draft`: not
 * published and not disabled. `disabled`: taken offline by the site team.
 */
export const INVITATION_FILTERS = ['all', 'live', 'draft', 'disabled'] as const;
export type InvitationFilter = (typeof INVITATION_FILTERS)[number];

export const listInvitationsQuerySchema = z.object({
  status: z.enum(INVITATION_FILTERS).default('all'),
  /** Matches the link (a full URL works too), the title, and the owner. */
  q: search,
  /** A design's slug. */
  template: templateSlugSchema.optional(),
  page,
  pageSize,
});
export type ListInvitationsQuery = z.infer<typeof listInvitationsQuerySchema>;

export const disableInvitationSchema = z.strictObject({
  /** Emailed to the owner and shown on their dashboard. */
  note: z.string().trim().min(3, 'Tell the owner why (they see this)').max(500),
});

export const changeRoleSchema = z.strictObject({
  role: z.enum(['USER', 'ADMIN']),
});

export const ADMIN_TARGET_TYPES = [
  'USER',
  'ORDER',
  'TEMPLATE',
  'INVITATION',
  'USER_LIST',
] as const;

export const activityQuerySchema = z.object({
  admin: adminIdParamSchema.optional(),
  targetType: z.enum(ADMIN_TARGET_TYPES).optional(),
  targetId: adminIdParamSchema.optional(),
  page,
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});
export type ActivityQuery = z.infer<typeof activityQuerySchema>;

const categorySlugs = TEMPLATE_CATEGORIES.map((c) => c.slug) as [
  string,
  ...string[],
];

/** Catalog fields: they belong to the admin (the seed sets them only on create). */
const catalogFields = {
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
};

/** An ISO time with a zone ("2026-12-20T00:00:00+05:30"), or null to clear it. */
const discountTime = z.iso
  .datetime({ offset: true, message: 'Enter a date and time' })
  .transform((s) => new Date(s))
  .nullable();

/**
 * A discount (Phase 12): a whole percentage off the price, with an optional
 * window. `discountPercent: null` switches it off (and clears the dates).
 * Cross-field rules (end after start, ≥ ₹1 after the discount) are checked
 * in AdminCatalogService against the saved values.
 */
const discountFields = {
  discountPercent: z
    .number()
    .int('Use a whole number')
    .min(1, 'At least 1%')
    .max(MAX_DISCOUNT_PERCENT, `At most ${MAX_DISCOUNT_PERCENT}%`)
    .nullable(),
  discountStartsAt: discountTime,
  discountEndsAt: discountTime,
};

/** Catalog fields an admin may change. The HTML is replaced separately. */
export const updateTemplateSchema = z
  .strictObject({ ...catalogFields, ...discountFields })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateTemplateInput = z.infer<typeof updateTemplateSchema>;

/** A design's page source. Checked in full by analyzeTemplate. */
const html = z
  .string()
  .min(1, 'Paste or choose the HTML file')
  .max(MAX_HTML_BYTES, `The page can be up to ${MAX_HTML_BYTES / 1000} kB`);

export const checkTemplateSchema = z.strictObject({
  html,
  /** An existing design, so its uploaded assets count as present. */
  templateId: adminIdParamSchema.optional(),
});
export type CheckTemplateInput = z.infer<typeof checkTemplateSchema>;

export const previewTemplateSchema = z.strictObject({
  html,
  templateId: adminIdParamSchema.optional(),
  /** Defaults to the manifest's sample content. */
  data: z.record(z.string(), z.unknown()).optional(),
});
export type PreviewTemplateInput = z.infer<typeof previewTemplateSchema>;

/** A new design. It starts hidden, so assets can be uploaded and checked first. */
export const createTemplateSchema = z.strictObject({
  html,
  slug: templateSlugSchema,
  name: catalogFields.name,
  description: catalogFields.description,
  category: catalogFields.category,
  tags: catalogFields.tags.default([]),
  priceInPaise: catalogFields.priceInPaise,
});
export type CreateTemplateInput = z.infer<typeof createTemplateSchema>;

export const replaceTemplateHtmlSchema = z.strictObject({ html });

export const assetNameParamSchema = z.string().min(1).max(90);

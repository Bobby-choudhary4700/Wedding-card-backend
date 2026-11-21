import { z } from 'zod';
import { CATEGORY_SLUGS } from './template-categories.js';
import { schemaToZod, templateSchemaSchema } from './template-schema.js';

/**
 * A template's manifest.json, which lives next to its React component in the
 * frontend (src/templates/<componentKey>/manifest.json). `pnpm db:seed` syncs
 * manifests into the Template table.
 */
export const templateManifestSchema = z
  .strictObject({
    componentKey: z
      .string()
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'must be kebab-case'),
    slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'must be kebab-case'),
    name: z.string().min(2).max(60),
    description: z.string().min(20).max(500),
    category: z.enum(CATEGORY_SLUGS),
    tags: z.array(z.string().min(1).max(30)).max(12).default([]),
    /** INR in paise: 149900 is ₹1,499. */
    priceInPaise: z.int().min(0).max(10_000_000),
    sortOrder: z.int().default(0),
    isActive: z.boolean().default(true),
    seoTitle: z.string().max(70).optional(),
    seoDescription: z.string().max(160).optional(),
    schema: templateSchemaSchema,
    defaultData: z.record(z.string(), z.unknown()),
  })
  .superRefine((manifest, ctx) => {
    // The sample content is what the catalog shows, so it must be publishable.
    const result = schemaToZod(manifest.schema, 'publish').safeParse(
      manifest.defaultData,
    );
    if (!result.success) {
      for (const issue of result.error.issues) {
        ctx.addIssue({
          code: 'custom',
          path: ['defaultData', ...issue.path.map(String)],
          message: issue.message,
        });
      }
    }
  });

export type TemplateManifest = z.infer<typeof templateManifestSchema>;

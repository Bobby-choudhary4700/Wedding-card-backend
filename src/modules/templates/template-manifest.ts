import { z } from 'zod';

/** "{brideName} & {groomName} are getting married": placeholders are field keys. */
const pattern = z.string().min(1).max(160);

/**
 * How a published invitation presents itself in link previews (WhatsApp,
 * social media) and which link to suggest. Placeholders name top-level
 * text, date, time or select fields of the design.
 */
export const shareSchema = z.strictObject({
  title: pattern,
  description: pattern.optional(),
  slug: pattern.optional(),
});
export type TemplateShare = z.infer<typeof shareSchema>;

export function placeholdersIn(text: string): string[] {
  return [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
}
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
    share: shareSchema.optional(),
  })
  .superRefine((manifest, ctx) => {
    if (manifest.share) {
      const usable = new Set(
        manifest.schema.sections.flatMap((s) =>
          s.fields
            .filter((f) => ['text', 'date', 'time', 'select'].includes(f.type))
            .map((f) => f.key),
        ),
      );
      for (const [part, text] of Object.entries(manifest.share)) {
        for (const key of placeholdersIn(text ?? '')) {
          if (!usable.has(key)) {
            ctx.addIssue({
              code: 'custom',
              path: ['share', part],
              message: `{${key}} is not a text, date, time or select field of this design`,
            });
          }
        }
      }
    }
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

import { z } from 'zod';
import { CATEGORY_SLUGS } from './template-categories.js';
import { schemaToZod, templateSchemaSchema } from './template-schema.js';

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

/** Kebab-case design slugs: they appear in catalog URLs. */
export const templateSlugSchema = z
  .string()
  .regex(
    /^[a-z0-9]+(-[a-z0-9]+)*$/,
    'use lowercase letters, numbers and single hyphens',
  )
  .min(3)
  .max(60);

/**
 * The manifest a design's HTML carries in
 * `<script type="application/json" id="wc-manifest">`: its editable fields,
 * sample content and share text, plus optional catalog defaults.
 *
 * Catalog fields (name, price, …) are optional here. The admin dashboard
 * asks for them when a design is uploaded (pre-filled from the manifest), and
 * the starter designs in templates/ must have them, because the seed creates
 * designs from them (see template-sync.ts).
 */
export const templateManifestSchema = z
  .strictObject({
    name: z.string().min(2).max(80).optional(),
    description: z.string().min(10).max(600).optional(),
    category: z.enum(CATEGORY_SLUGS).optional(),
    tags: z.array(z.string().min(1).max(30)).max(12).optional(),
    /** INR in paise: 149900 is ₹1,499. */
    priceInPaise: z.int().min(100).max(10_000_000).optional(),
    sortOrder: z.int().min(-1000).max(1000).optional(),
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

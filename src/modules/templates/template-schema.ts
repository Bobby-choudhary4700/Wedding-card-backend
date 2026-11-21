import { z } from 'zod';

/**
 * Template schema format, version 1 (PLAN.md §4.1).
 *
 * A template's `schema` lists the fields a customer can edit, grouped into
 * sections for the editor. The customer's content (`Invitation.data`) is a
 * flat object keyed by field `key`. Sections only drive the editor's layout.
 *
 * The same format is described in the frontend's src/templates/types.ts.
 * Keep the two in sync.
 */

// ── The schema format itself ─────────────────────────────────────────────

/** camelCase field keys: they become JSON properties and React props. */
const fieldKey = z
  .string()
  .regex(/^[a-z][a-zA-Z0-9]{0,39}$/, 'must be camelCase, max 40 chars');

const base = {
  key: fieldKey,
  label: z.string().min(1).max(60),
  help: z.string().max(200).optional(),
  required: z.boolean().optional(),
};

const textField = z.strictObject({
  ...base,
  type: z.literal('text'),
  maxLength: z.int().min(1).max(500).optional(),
  placeholder: z.string().max(100).optional(),
});
const textareaField = z.strictObject({
  ...base,
  type: z.literal('textarea'),
  maxLength: z.int().min(1).max(5000).optional(),
  placeholder: z.string().max(200).optional(),
});
const dateField = z.strictObject({ ...base, type: z.literal('date') });
const timeField = z.strictObject({ ...base, type: z.literal('time') });
const urlField = z.strictObject({ ...base, type: z.literal('url') });
const colorField = z.strictObject({ ...base, type: z.literal('color') });
const toggleField = z.strictObject({ ...base, type: z.literal('toggle') });
const imageField = z.strictObject({ ...base, type: z.literal('image') });
const galleryField = z.strictObject({
  ...base,
  type: z.literal('gallery'),
  maxItems: z.int().min(1).max(48).optional(),
});
const selectField = z.strictObject({
  ...base,
  type: z.literal('select'),
  options: z
    .array(
      z.strictObject({
        value: z.string().min(1).max(60),
        label: z.string().min(1).max(60),
      }),
    )
    .min(1)
    .max(50),
});

/** Fields allowed inside a `list` item (no nesting of lists or galleries). */
const itemField = z.discriminatedUnion('type', [
  textField,
  textareaField,
  dateField,
  timeField,
  urlField,
  colorField,
  toggleField,
  imageField,
  selectField,
]);

const listField = z.strictObject({
  ...base,
  type: z.literal('list'),
  /** Singular noun for the editor's "Add event" button. */
  itemLabel: z.string().min(1).max(30),
  minItems: z.int().min(0).max(50).optional(),
  maxItems: z.int().min(1).max(50).optional(),
  itemFields: z.array(itemField).min(1).max(12),
});

export const fieldSchema = z.discriminatedUnion('type', [
  textField,
  textareaField,
  dateField,
  timeField,
  urlField,
  colorField,
  toggleField,
  imageField,
  galleryField,
  selectField,
  listField,
]);

export const templateSchemaSchema = z
  .strictObject({
    version: z.literal(1),
    sections: z
      .array(
        z.strictObject({
          id: fieldKey,
          label: z.string().min(1).max(60),
          description: z.string().max(200).optional(),
          fields: z.array(fieldSchema).min(1).max(40),
        }),
      )
      .min(1)
      .max(20),
  })
  .superRefine((schema, ctx) => {
    const seen = new Set<string>();
    schema.sections.forEach((section, s) =>
      section.fields.forEach((field, f) => {
        if (seen.has(field.key)) {
          ctx.addIssue({
            code: 'custom',
            path: ['sections', s, 'fields', f, 'key'],
            message: `duplicate field key "${field.key}"`,
          });
        }
        seen.add(field.key);
        if (field.type === 'list') {
          const itemKeys = new Set<string>();
          field.itemFields.forEach((item, i) => {
            if (itemKeys.has(item.key)) {
              ctx.addIssue({
                code: 'custom',
                path: ['sections', s, 'fields', f, 'itemFields', i, 'key'],
                message: `duplicate item key "${item.key}"`,
              });
            }
            itemKeys.add(item.key);
          });
          if (
            field.minItems !== undefined &&
            field.maxItems !== undefined &&
            field.minItems > field.maxItems
          ) {
            ctx.addIssue({
              code: 'custom',
              path: ['sections', s, 'fields', f],
              message: 'minItems is greater than maxItems',
            });
          }
        }
      }),
    );
  });

export type TemplateSchema = z.infer<typeof templateSchemaSchema>;
export type TemplateField = z.infer<typeof fieldSchema>;
type ItemField = z.infer<typeof itemField>;

// ── Validating customer content against a schema ─────────────────────────

/**
 * `draft` (editor autosave): every field may be empty or missing, but
 * whatever is present must be well-formed.
 * `publish`: required fields must be filled and lists must meet minItems.
 */
export type DataMode = 'draft' | 'publish';

const DEFAULT_TEXT_MAX = 200;
const DEFAULT_TEXTAREA_MAX = 2000;
const DEFAULT_GALLERY_MAX = 24;
const DEFAULT_LIST_MAX = 20;

/**
 * Image values are `{ url, alt? }`. Only https URLs and same-site paths are
 * allowed, because published invites render them directly.
 */
export const imageValueSchema = z.strictObject({
  url: z
    .string()
    .max(2048)
    .refine(
      (url) => /^https:\/\//i.test(url) || /^\/(?!\/)/.test(url),
      'must be an https:// URL or a /path',
    ),
  alt: z.string().max(200).optional(),
});

/** Only http(s), so a `javascript:` link can never reach a published page. */
// Messages are shown to customers in the editor, so they're plain-language.
const safeUrl = z
  .url({
    protocol: /^https?$/,
    hostname: z.regexes.domain,
    error: 'Enter a full link, starting with https://',
  })
  .max(2048, 'This link is too long');

const isoDate = z.iso.date({ error: 'Pick a date' }); // YYYY-MM-DD
const isoTime = z.iso.time({ precision: -1, error: 'Pick a time' }); // HH:MM

type ScalarField = Exclude<TemplateField, { type: 'list' }> | ItemField;

function valueSchema(field: ScalarField, mode: DataMode): z.ZodType {
  const required = mode === 'publish' && field.required === true;
  /** Strings: '' means "not filled in". Required fields reject it on publish. */
  const blankable = (schema: z.ZodString | z.ZodType) =>
    required ? schema : z.union([z.literal(''), schema]).optional();

  switch (field.type) {
    case 'text':
    case 'textarea': {
      const max =
        field.maxLength ??
        (field.type === 'text' ? DEFAULT_TEXT_MAX : DEFAULT_TEXTAREA_MAX);
      const s = z.string().trim().max(max);
      return required ? s.min(1, `${field.label} is required`) : s.optional();
    }
    case 'date':
      return blankable(isoDate);
    case 'time':
      return blankable(isoTime);
    case 'url':
      return blankable(safeUrl);
    case 'color':
      return blankable(z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Pick a colour'));
    case 'toggle':
      return required ? z.boolean() : z.boolean().optional();
    case 'select': {
      const values = field.options.map((o) => o.value) as [string, ...string[]];
      return blankable(z.enum(values));
    }
    case 'image':
      return required
        ? imageValueSchema
        : imageValueSchema.nullable().optional();
    case 'gallery': {
      const arr = z
        .array(imageValueSchema)
        .max(field.maxItems ?? DEFAULT_GALLERY_MAX);
      return required && mode === 'publish'
        ? arr.min(1, `${field.label} needs at least one photo`)
        : arr.optional();
    }
  }
}

function listSchema(
  field: Extract<TemplateField, { type: 'list' }>,
  mode: DataMode,
): z.ZodType {
  const item = z.object(
    Object.fromEntries(
      field.itemFields.map((f) => [f.key, valueSchema(f, mode)]),
    ),
  );
  let arr = z.array(item).max(field.maxItems ?? DEFAULT_LIST_MAX);
  if (mode === 'publish') {
    const min = Math.max(field.minItems ?? 0, field.required ? 1 : 0);
    if (min > 0)
      arr = arr.min(
        min,
        `Add at least ${min} ${field.itemLabel.toLowerCase()}`,
      );
    return arr;
  }
  return arr.optional();
}

/**
 * Builds the validator for an invitation's content. Unknown keys are
 * stripped, so fields removed from a template drop out of saved data.
 */
export function schemaToZod(
  schema: TemplateSchema,
  mode: DataMode,
): z.ZodObject {
  const shape: Record<string, z.ZodType> = {};
  for (const section of schema.sections) {
    for (const field of section.fields) {
      shape[field.key] =
        field.type === 'list'
          ? listSchema(field, mode)
          : valueSchema(field, mode);
    }
  }
  return z.object(shape);
}

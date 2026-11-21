import type { TemplateSchema } from '../templates/template-schema.js';

/**
 * Every image URL in an invitation's data, with its path, found by walking
 * the template schema (image, gallery, and image fields inside lists). Used
 * to make sure customers only reference photos they uploaded themselves.
 */
export function collectImageUrls(
  schema: TemplateSchema,
  data: Record<string, unknown>,
): { path: string; url: string }[] {
  const found: { path: string; url: string }[] = [];
  const urlOf = (v: unknown) =>
    typeof v === 'object' &&
    v !== null &&
    typeof (v as { url?: unknown }).url === 'string'
      ? (v as { url: string }).url
      : null;

  for (const section of schema.sections) {
    for (const field of section.fields) {
      const value = data[field.key];
      if (field.type === 'image') {
        const url = urlOf(value);
        if (url) found.push({ path: field.key, url });
      } else if (field.type === 'gallery' && Array.isArray(value)) {
        value.forEach((item, i) => {
          const url = urlOf(item);
          if (url) found.push({ path: `${field.key}.${i}`, url });
        });
      } else if (field.type === 'list' && Array.isArray(value)) {
        const imageKeys = field.itemFields
          .filter((f) => f.type === 'image')
          .map((f) => f.key);
        value.forEach((item, i) => {
          if (typeof item !== 'object' || item === null) return;
          for (const key of imageKeys) {
            const url = urlOf((item as Record<string, unknown>)[key]);
            if (url) found.push({ path: `${field.key}.${i}.${key}`, url });
          }
        });
      }
    }
  }
  return found;
}

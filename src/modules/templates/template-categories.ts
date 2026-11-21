/**
 * Catalog categories. The slug appears in URLs (/templates/category/<slug>)
 * and in each manifest's `category`. The label and description feed the
 * category pages and their SEO.
 */
export const TEMPLATE_CATEGORIES = [
  {
    slug: 'indian',
    label: 'Indian weddings',
    description:
      'Rich, festive designs for multi-day Indian celebrations: Haldi, Mehendi, Sangeet, the wedding and the reception.',
  },
  {
    slug: 'minimal',
    label: 'Minimal & modern',
    description:
      'Clean layouts, refined typography and lots of breathing room.',
  },
  {
    slug: 'floral',
    label: 'Floral & botanical',
    description: 'Soft florals, greenery and garden-inspired details.',
  },
  {
    slug: 'save-the-date',
    label: 'Save the date',
    description:
      'Short, sweet announcements to send before the full invitation.',
  },
] as const;

export type TemplateCategorySlug = (typeof TEMPLATE_CATEGORIES)[number]['slug'];

export const CATEGORY_SLUGS = TEMPLATE_CATEGORIES.map((c) => c.slug) as [
  TemplateCategorySlug,
  ...TemplateCategorySlug[],
];

import {
  Liquid,
  Tag,
  type TagToken,
  type Template,
  type TopLevelToken,
} from 'liquidjs';
import {
  templateManifestSchema,
  type TemplateManifest,
} from './template-manifest.js';
import type { TemplateField, TemplateSchema } from './template-schema.js';

/**
 * Designs are single HTML pages with Liquid placeholders (PLAN.md Phase 9,
 * guide for authors: templates/README.md). This file turns a page's source
 * into something renderable, checks it, and renders it. It's plain
 * functions with no Nest dependencies, so the seed and `pnpm
 * templates:check` use exactly the same rules as the admin dashboard.
 *
 * Trust model: admins write the HTML and are trusted. Customers only supply
 * data, which is never trusted: every value is HTML-escaped on output, and
 * the checks below reject the places where escaping isn't enough (inside
 * <script> and in on* attributes). The page itself is then served sandboxed
 * with a strict CSP (see buildCsp).
 */

/** The page source, manifest included. Hand-written designs are 20–80 kB. */
export const MAX_HTML_BYTES = 600_000;

const MANIFEST_BLOCK =
  /<script\b[^>]*\bid\s*=\s*["']wc-manifest["'][^>]*>([\s\S]*?)<\/script\s*>/i;

export type RenderMode = 'sample' | 'preview' | 'live';

/** A checked, parsed design, ready to render. */
export interface CompiledTemplate {
  manifest: TemplateManifest;
  templates: Template[];
  /** Asset names the page refers to with `'name' | asset_url`. */
  assetNames: string[];
}

export type AnalyzeResult =
  | {
      ok: true;
      compiled: CompiledTemplate;
      /** Not fatal: shown to the admin (missing assets, for example). */
      warnings: string[];
    }
  | { ok: false; problems: string[] };

// ── The Liquid engine ─────────────────────────────────────────────────

/** Replaces tags that read other files: a design is one self-contained page. */
class UnsupportedTag extends Tag {
  constructor(token: TagToken, remainTokens: TopLevelToken[], liquid: Liquid) {
    super(token, remainTokens, liquid);
    throw new Error(
      `{% ${token.name} %} isn't supported: a design is a single page`,
    );
  }
  render(): void {}
}

/** Per-render values the filters need, passed in render globals. */
interface RenderEnv {
  assets: Record<string, string>;
}
const ENV_KEY = '__wc';

function createEngine(): Liquid {
  const engine = new Liquid({
    // Every {{ output }} is HTML-escaped. `raw` is re-registered below as a
    // plain filter, so nothing can switch the escaping off.
    outputEscape: 'escape',
    strictFilters: true,
    strictVariables: false,
    ownPropertyOnly: true,
    // An empty in-memory file map: no tag can ever read from disk.
    templates: {},
    parseLimit: MAX_HTML_BYTES * 2,
    renderLimit: 2_000,
    memoryLimit: 50_000_000,
  });
  for (const name of ['include', 'render', 'layout', 'block']) {
    engine.registerTag(name, UnsupportedTag);
  }
  engine.registerFilter('raw', (value: unknown) => value);

  engine.registerFilter('format_date', (value: unknown, style?: unknown) =>
    formatDate(str(value), typeof style === 'string' ? style : 'long'),
  );
  engine.registerFilter('date_part', (value: unknown, part?: unknown) =>
    datePart(str(value), typeof part === 'string' ? part : 'day'),
  );
  engine.registerFilter('format_time', (value: unknown) =>
    formatTime(str(value)),
  );
  engine.registerFilter('tel_href', (value: unknown) => telHref(str(value)));
  engine.registerFilter('mailto_href', (value: unknown) => {
    const v = str(value);
    return /^[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}$/i.test(v) ? `mailto:${v}` : '';
  });
  engine.registerFilter('safe_url', (value: unknown) => safeUrl(str(value)));
  engine.registerFilter('initials', (value: unknown, other?: unknown) =>
    [str(value), str(other)]
      .map((s) => s.charAt(0).toUpperCase())
      .filter(Boolean)
      .join(' & '),
  );
  /** `{{ brideName | or: "Bride" }}`: the fallback while a field is blank. */
  engine.registerFilter('or', (value: unknown, fallback?: unknown) =>
    isBlank(value) ? fallback : value,
  );
  engine.registerFilter('asset_url', function (value: unknown) {
    const env = this.context.globals[ENV_KEY] as RenderEnv | undefined;
    return env?.assets[str(value)] ?? '';
  });
  return engine;
}

const engine = createEngine();

// ── Analysing a page ──────────────────────────────────────────────────

/**
 * Parses and checks a design's source. `knownAssets` are the names already
 * uploaded for it; references to other names are warnings, since assets are
 * uploaded after the design is created.
 */
export async function analyzeTemplate(
  source: string,
  knownAssets: string[] = [],
): Promise<AnalyzeResult> {
  const problems: string[] = [];
  if (Buffer.byteLength(source) > MAX_HTML_BYTES) {
    return {
      ok: false,
      problems: [
        `The page is larger than ${MAX_HTML_BYTES / 1000} kB. Move images and fonts into assets.`,
      ],
    };
  }

  // 1. The manifest block.
  const match = MANIFEST_BLOCK.exec(source);
  let manifest: TemplateManifest | null = null;
  if (!match) {
    problems.push(
      'Add the manifest: <script type="application/json" id="wc-manifest">{ "schema": …, "defaultData": … }</script>',
    );
  } else {
    let raw: unknown;
    try {
      raw = JSON.parse(match[1]);
    } catch (error) {
      problems.push(
        `The manifest isn't valid JSON: ${(error as Error).message}`,
      );
    }
    if (raw !== undefined) {
      const parsed = templateManifestSchema.safeParse(raw);
      if (parsed.success) manifest = parsed.data;
      else {
        for (const issue of parsed.error.issues) {
          problems.push(
            `Manifest → ${issue.path.join('.') || '(root)'}: ${issue.message}`,
          );
        }
      }
    }
  }
  const page = stripManifest(source);

  // 2. Structure and the places where escaping isn't enough.
  if (!/<head[\s>]/i.test(page) || !/<body[\s>]/i.test(page)) {
    problems.push('The page needs a <head> and a <body>.');
  }
  problems.push(...unsafePlaceholders(page));

  // 3. Liquid syntax.
  let templates: Template[] | null = null;
  try {
    templates = engine.parse(page);
  } catch (error) {
    problems.push(`Template syntax: ${liquidMessage(error)}`);
  }

  if (!manifest || !templates || problems.length > 0) {
    return { ok: false, problems };
  }

  // 4. Every variable must be a field of the design (or `wc`).
  const fields = new Set(
    manifest.schema.sections.flatMap((s) => s.fields.map((f) => f.key)),
  );
  fields.add('wc');
  const { globals } = engine.analyzeSync(templates, { partials: false });
  for (const [name, uses] of Object.entries(globals)) {
    if (fields.has(name)) continue;
    const where = uses
      .slice(0, 3)
      .map((v) => `line ${v.location.row}`)
      .join(', ');
    problems.push(
      `{{ ${name} }} (${where}) isn't a field of this design. Add it to the manifest's schema, or fix the name.`,
    );
  }

  // 5. Test renders: the sample content, and a completely blank draft.
  const assetNames = [
    ...new Set(
      [...page.matchAll(/["']([^"'{}]+)["']\s*\|\s*asset_url\b/g)].map(
        (m) => m[1],
      ),
    ),
  ];
  const compiled: CompiledTemplate = { manifest, templates, assetNames };
  if (problems.length === 0) {
    const assets = Object.fromEntries(
      assetNames.map((n) => [n, `https://assets.invalid/${n}`]),
    );
    for (const [label, data] of [
      ['the sample content', manifest.defaultData],
      ['an empty draft', {}],
    ] as const) {
      try {
        await renderBody(compiled, data, { mode: 'preview', assets });
      } catch (error) {
        problems.push(`Rendering ${label} failed: ${liquidMessage(error)}`);
      }
    }
  }
  if (problems.length > 0) return { ok: false, problems };

  const known = new Set(knownAssets);
  const warnings = assetNames
    .filter((n) => !known.has(n))
    .map((n) => `Asset "${n}" isn't uploaded yet. Upload it under Assets.`);
  return { ok: true, compiled, warnings };
}

export function stripManifest(source: string): string {
  return source.replace(MANIFEST_BLOCK, '');
}

/**
 * Placeholders inside <script> or on* attributes: HTML escaping doesn't
 * protect JavaScript, so customer text there could run as code.
 */
function unsafePlaceholders(page: string): string[] {
  const problems: string[] = [];
  const liquid = /\{\{|\{%/;
  for (const m of page.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    if (liquid.test(m[1])) {
      problems.push(
        `Line ${lineOf(page, m.index)}: placeholders aren't allowed inside <script>. Scripts read the content from the #wc-data JSON instead (see the guide).`,
      );
    }
  }
  for (const m of page.matchAll(
    /<[a-z][^>]*?\s(on[a-z]+)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi,
  )) {
    if (liquid.test(m[2])) {
      problems.push(
        `Line ${lineOf(page, m.index)}: placeholders aren't allowed in ${m[1]}="…". Use a data-* attribute and read it from a script.`,
      );
    }
  }
  return problems;
}

// ── Rendering ─────────────────────────────────────────────────────────

export interface RenderOptions {
  mode: RenderMode;
  /** Asset name → absolute URL. */
  assets: Record<string, string>;
  /** Makes same-site paths (/api/…) absolute. Identity if omitted. */
  absolutize?: (url: string) => string;
}

export interface PageOptions extends RenderOptions {
  /** The CSP for the <meta> tag (without `sandbox`, which meta can't carry). */
  cspMeta: string;
  /** Live pages: title, description and link-preview tags. */
  live?: {
    title: string;
    description: string;
    url: string;
    imageUrl: string;
    allowIndex: boolean;
    /** Small credit line, plain text, links to the site. */
    footer: { text: string; href: string };
  };
}

/**
 * The full page: the design rendered with `data`, plus what the platform
 * adds (CSP meta, link-preview tags, the #wc-data JSON for scripts).
 */
export async function renderPage(
  compiled: CompiledTemplate,
  data: Record<string, unknown>,
  options: PageOptions,
): Promise<string> {
  const scope = toScope(compiled.manifest.schema, data, options.absolutize);
  const html = await renderScope(compiled, scope, options);

  const head: string[] = [
    `<meta http-equiv="Content-Security-Policy" content="${escapeHtml(options.cspMeta)}">`,
  ];
  const live = options.live;
  if (live) {
    head.push(
      `<title>${escapeHtml(live.title)}</title>`,
      `<meta name="description" content="${escapeHtml(live.description)}">`,
      `<meta name="robots" content="${live.allowIndex ? 'index, nofollow' : 'noindex, nofollow'}">`,
      `<link rel="canonical" href="${escapeHtml(live.url)}">`,
      `<meta property="og:type" content="website">`,
      `<meta property="og:title" content="${escapeHtml(live.title)}">`,
      `<meta property="og:description" content="${escapeHtml(live.description)}">`,
      `<meta property="og:url" content="${escapeHtml(live.url)}">`,
      `<meta property="og:image" content="${escapeHtml(live.imageUrl)}">`,
      `<meta name="twitter:card" content="summary_large_image">`,
    );
  } else {
    head.push('<meta name="robots" content="noindex, nofollow">');
  }
  head.push(
    `<script type="application/json" id="wc-data">${scriptJson({ ...scope, wc: { mode: options.mode } })}</script>`,
  );

  const bodyEnd: string[] = [];
  if (live) {
    bodyEnd.push(
      `<p style="all:initial;display:block;padding:20px 16px 28px;text-align:center;font:13px/1.4 system-ui,sans-serif;color:#77706a;background:#faf7f2">` +
        `<a href="${escapeHtml(live.footer.href)}" target="_blank" rel="noopener" style="color:inherit">${escapeHtml(live.footer.text)}</a></p>`,
    );
  }
  if (options.mode === 'preview') bodyEnd.push(PREVIEW_SCRIPT);

  return neutralizeScriptUrls(inject(html, head.join(''), bodyEnd.join('')));
}

/** Just the design, without anything the platform adds. Used by the checks. */
async function renderBody(
  compiled: CompiledTemplate,
  data: Record<string, unknown>,
  options: RenderOptions,
): Promise<string> {
  const scope = toScope(compiled.manifest.schema, data, options.absolutize);
  return renderScope(compiled, scope, options);
}

async function renderScope(
  compiled: CompiledTemplate,
  scope: Record<string, unknown>,
  options: RenderOptions,
): Promise<string> {
  const env: RenderEnv = { assets: options.assets };
  const out: unknown = await engine.render(
    compiled.templates,
    { ...scope, wc: { mode: options.mode } },
    { globals: { [ENV_KEY]: env } },
  );
  return String(out);
}

/**
 * In the editor preview: reports the scroll position to the editor and
 * restores it when asked, so re-rendering on every edit doesn't jump to the top.
 */
const PREVIEW_SCRIPT =
  '<script>(function(){var t;addEventListener("scroll",function(){clearTimeout(t);t=setTimeout(function(){parent.postMessage({type:"wc:scroll",y:scrollY},"*")},80)},{passive:true});' +
  'addEventListener("message",function(e){if(e.source===parent&&e.data&&e.data.type==="wc:restore-scroll"){scrollTo(0,+e.data.y||0)}});' +
  'parent.postMessage({type:"wc:ready"},"*")})()</script>';

/**
 * Turns saved content into what the page sees: every field present, blank
 * strings and empty lists as nil (so `{% if venue %}` means "filled in"),
 * images as `{ url, alt }` with absolute URLs, and nothing that isn't in the
 * schema.
 */
export function toScope(
  schema: TemplateSchema,
  data: Record<string, unknown>,
  absolutize: (url: string) => string = (u) => u,
): Record<string, unknown> {
  const scope: Record<string, unknown> = {};
  for (const section of schema.sections) {
    for (const field of section.fields) {
      scope[field.key] = scopeValue(field, data[field.key], absolutize);
    }
  }
  return scope;
}

function scopeValue(
  field:
    | TemplateField
    | Extract<TemplateField, { type: 'list' }>['itemFields'][number],
  value: unknown,
  absolutize: (url: string) => string,
): unknown {
  switch (field.type) {
    case 'toggle':
      return typeof value === 'boolean' ? value : null;
    case 'image':
      return toImage(value, absolutize);
    case 'gallery': {
      const images = Array.isArray(value)
        ? value.map((v) => toImage(v, absolutize)).filter(Boolean)
        : [];
      return images.length > 0 ? images : null;
    }
    case 'list': {
      const items = Array.isArray(value)
        ? value
            .filter(
              (v): v is Record<string, unknown> =>
                typeof v === 'object' && v !== null && !Array.isArray(v),
            )
            .map((item) =>
              Object.fromEntries(
                field.itemFields.map((f) => [
                  f.key,
                  scopeValue(f, item[f.key], absolutize),
                ]),
              ),
            )
        : [];
      return items.length > 0 ? items : null;
    }
    case 'url': {
      const v = str(value);
      return safeUrl(v) || null;
    }
    // Colours often go into a <style> block, so only exact #rrggbb gets through
    // (previews render unsaved content that hasn't been validated).
    case 'color': {
      const v = str(value);
      return /^#[0-9a-f]{6}$/i.test(v) ? v : null;
    }
    default: {
      const v = str(value);
      return v === '' ? null : v;
    }
  }
}

function toImage(
  value: unknown,
  absolutize: (url: string) => string,
): { url: string; alt: string } | null {
  if (typeof value !== 'object' || value === null) return null;
  const { url, alt } = value as Record<string, unknown>;
  if (typeof url !== 'string') return null;
  if (!/^https:\/\//i.test(url) && !/^\/(?!\/)/.test(url)) return null;
  return {
    url: url.startsWith('/') ? absolutize(url) : url,
    alt: typeof alt === 'string' ? alt : '',
  };
}

// ── Formatting (the same rules as the frontend's former templates) ────

function parseDate(iso: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return null;
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return Number.isNaN(date.getTime()) ? null : date;
}

const DATE_STYLES: Record<string, Intl.DateTimeFormatOptions> = {
  /** Saturday, 14 February 2027 */
  long: { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' },
  /** 14 February 2027 */
  medium: { day: 'numeric', month: 'long', year: 'numeric' },
  /** Sat, 14 Feb */
  short: { weekday: 'short', day: 'numeric', month: 'short' },
  /** 14 Feb 2027 */
  compact: { day: 'numeric', month: 'short', year: 'numeric' },
};
const dateFormatters = new Map<string, Intl.DateTimeFormat>();

/** Calendar dates have no time zone, so they're formatted in UTC. */
export function formatDate(iso: string, style = 'long'): string {
  const date = parseDate(iso);
  if (!date) return '';
  const key = style in DATE_STYLES ? style : 'long';
  let f = dateFormatters.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat('en-IN', {
      ...DATE_STYLES[key],
      timeZone: 'UTC',
    });
    dateFormatters.set(key, f);
  }
  return f.format(date);
}

/** day (14), dd (14), mm (02), month (February), mon (Feb), year (2027), weekday (Saturday) */
export function datePart(iso: string, part: string): string {
  const date = parseDate(iso);
  if (!date) return '';
  const fmt = (o: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat('en-IN', { ...o, timeZone: 'UTC' }).format(date);
  switch (part) {
    case 'dd':
      return String(date.getUTCDate()).padStart(2, '0');
    case 'mm':
      return String(date.getUTCMonth() + 1).padStart(2, '0');
    case 'month':
      return fmt({ month: 'long' });
    case 'mon':
      return fmt({ month: 'short' });
    case 'year':
      return String(date.getUTCFullYear());
    case 'weekday':
      return fmt({ weekday: 'long' });
    default:
      return String(date.getUTCDate());
  }
}

/** "18:30" → "6:30 PM" */
export function formatTime(hhmm: string): string {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!m) return '';
  const hours = Number(m[1]);
  const h12 = hours % 12 === 0 ? 12 : hours % 12;
  return `${h12}:${m[2]} ${hours >= 12 ? 'PM' : 'AM'}`;
}

/** A phone number as a tel: link (digits and a leading + only), or "". */
export function telHref(phone: string): string {
  const digits = phone.replace(/[^\d+]/g, '');
  return digits.replace(/\+/g, '').length >= 6 ? `tel:${digits}` : '';
}

/** Only http(s) links, or "". */
function safeUrl(url: string): string {
  return /^https?:\/\/[^\s]+$/i.test(url) ? url : '';
}

// ── Helpers ───────────────────────────────────────────────────────────

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function isBlank(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    (typeof value === 'string' && value.trim() === '') ||
    (Array.isArray(value) && value.length === 0)
  );
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** JSON that's safe inside a <script> element. */
export function scriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/** Inserts right after the opening <head> and right before </body>. */
function inject(html: string, head: string, bodyEnd: string): string {
  let out = html.replace(/<head(\s[^>]*)?>/i, (m) => m + head);
  const close = out.search(/<\/body\s*>(?![\s\S]*<\/body\s*>)/i);
  out =
    close >= 0
      ? out.slice(0, close) + bodyEnd + out.slice(close)
      : out + bodyEnd;
  return out;
}

/**
 * Customer text placed in an href by a design (say, a phone field) could be
 * "javascript:…". Data is escaped, so it can only appear literally; this
 * neutralises such links, including ones with whitespace tricks.
 */
function neutralizeScriptUrls(html: string): string {
  return html.replace(
    /(\s(?:href|src|action|formaction|xlink:href)\s*=\s*)(["'])([\s\S]*?)\2/gi,
    (whole, attr: string, quote: string, value: string) => {
      // Browsers ignore control characters and spaces inside the scheme.
      // oxlint-disable-next-line no-control-regex
      const plain = value.replace(/[\u0000-\u0020]/g, '').toLowerCase();
      return /^(javascript:|vbscript:|data:text\/html)/.test(plain)
        ? `${attr}${quote}#${quote}`
        : whole;
    },
  );
}

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split('\n').length;
}

function liquidMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  // LiquidJS appends a source excerpt after the first line; keep the summary.
  return message.split('\n')[0].slice(0, 300);
}

// ── Content Security Policy ───────────────────────────────────────────

/**
 * The CSP every rendered design is served with. `sourceOrigins` are where
 * assets and customer photos load from (the CDN, or the site itself in
 * development). Designs can't fetch anything (`connect-src 'none'`), so they
 * can't call our API or track guests.
 *
 * The header version adds `sandbox`, which gives the page an opaque origin:
 * no cookies, no storage, even though invitations live on subdomains of the
 * main site. A <meta> CSP can't carry `sandbox`, so previews also use a
 * sandboxed iframe.
 */
export function buildCsp(
  sourceOrigins: string[],
  options: { sandbox: boolean; frameAncestors?: string[] },
): string {
  const src = [...new Set(sourceOrigins)].join(' ');
  const directives = [
    "default-src 'none'",
    `script-src 'unsafe-inline' ${src}`,
    `style-src 'unsafe-inline' https://fonts.googleapis.com ${src}`,
    `font-src https://fonts.gstatic.com data: ${src}`,
    `img-src data: blob: ${src}`,
    `media-src ${src}`,
    'frame-src https://www.google.com https://maps.google.com https://www.youtube-nocookie.com https://www.youtube.com https://player.vimeo.com',
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ];
  if (options.frameAncestors) {
    directives.push(
      `frame-ancestors ${options.frameAncestors.length ? options.frameAncestors.join(' ') : "'none'"}`,
    );
  }
  if (options.sandbox) {
    directives.push(
      'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox',
    );
  }
  return directives.join('; ');
}

// ── Share text (link previews) ────────────────────────────────────────

/**
 * Fills a share pattern ("{brideName} & {groomName} are getting married")
 * from the content. Dates and times are written out; empty values are
 * dropped with any separators left dangling. Same rules as the frontend's
 * fillPattern() in src/lib/share.ts.
 */
export function fillPattern(
  pattern: string | undefined,
  data: Record<string, unknown>,
): string {
  if (!pattern) return '';
  return pattern
    .replace(/\{(\w+)\}/g, (_, key: string) => {
      const v = str(data[key]);
      if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return formatDate(v);
      if (/^\d{2}:\d{2}$/.test(v)) return formatTime(v);
      return v;
    })
    .replace(/\s+/g, ' ')
    .replace(/^[\s·&,-]+|[\s·&,-]+$/g, '')
    .trim();
}

# Writing a design

A design is **one HTML page**. The platform fills in the customer's content and serves the page at `https://<invitation-slug>.<site>/`. Admins add designs in the dashboard (**Admin → Templates → New design**). The folders here hold the starter designs, which `pnpm db:seed` syncs.

Designs must be original. Don't copy layouts, artwork, text or assets from other invitation sites, and use only fonts and images you're licensed to use.

## The page

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond&display=swap" rel="stylesheet">
  <style>
    :root { --accent: {{ accentColor | default: "#b0413e" }}; }
    body { margin: 0; font-family: "Cormorant Garamond", serif; }
  </style>

  <script type="application/json" id="wc-manifest">
  {
    "name": "Rose Courtyard",
    "description": "A warm design with a hand-drawn courtyard arch.",
    "category": "floral",
    "tags": ["rose", "arch"],
    "priceInPaise": 129900,
    "schema": {
      "version": 1,
      "sections": [
        {
          "id": "couple",
          "label": "The couple",
          "fields": [
            { "key": "brideName", "type": "text", "label": "Bride's name", "required": true },
            { "key": "groomName", "type": "text", "label": "Groom's name", "required": true },
            { "key": "weddingDate", "type": "date", "label": "Wedding date", "required": true },
            { "key": "accentColor", "type": "color", "label": "Accent colour" }
          ]
        }
      ]
    },
    "defaultData": {
      "brideName": "Ananya",
      "groomName": "Kabir",
      "weddingDate": "2027-02-14"
    },
    "share": {
      "title": "{brideName} & {groomName} are getting married",
      "description": "Join us on {weddingDate}"
    }
  }
  </script>
</head>
<body>
  <h1>{{ brideName }} &amp; {{ groomName }}</h1>
  <p>{{ weddingDate | format_date }}</p>
  <img src="{{ 'arch.webp' | asset_url }}" alt="">
</body>
</html>
```

Rules the checker enforces:

- A full document with `<head>` and `<body>`, at most 600 kB. Put images and fonts in assets, not inline.
- One manifest block: `<script type="application/json" id="wc-manifest">`. It's removed before the page is served.
- Every `{{ variable }}` must be a field in the schema.
- **No placeholders inside `<script>` or `on…=""` attributes.** HTML escaping doesn't protect JavaScript. Scripts read the content from `#wc-data` (below).
- `{% include %}`, `{% render %}`, `{% layout %}` and `{% block %}` aren't available.
- The page must render with the sample content (`defaultData`) **and** with every field blank, because that's what a new draft looks like.

**Dashboard → Check** runs exactly these checks and lists every problem with its line number. **Preview** renders the page with the sample content.

## The manifest

| Key | |
|---|---|
| `schema` | The fields the editor shows, in sections. Required. |
| `defaultData` | Sample content for the catalog preview. It must pass publish validation: every required field filled in. Required. |
| `share` | Link-preview text. `{field}` placeholders must name top-level text, date, time or select fields. `title` is required; `description` and `slug` (a suggested link) are optional. |
| `name`, `description`, `category`, `tags`, `priceInPaise`, `sortOrder`, `seoTitle`, `seoDescription` | Catalog details. The dashboard form fills these in when you create a design, and you edit them there afterwards. Starter designs in this folder must set `name`, `description`, `category` and `priceInPaise`. |

`category` is one of `indian`, `minimal`, `floral`, `save-the-date`. Prices are in paise (₹1,299 = `129900`).

### Field types

| Type | In the page | Options |
|---|---|---|
| `text`, `textarea` | a string | `maxLength`, `placeholder` |
| `date` | `"2027-02-14"`; use `format_date` / `date_part` | |
| `time` | `"18:30"`; use `format_time` | |
| `url` | a safe `http(s)` link, or nil | |
| `color` | exactly `#rrggbb`, or nil | |
| `toggle` | `true`, `false`, or nil if never set | |
| `select` | the chosen `value` | `options: [{ "value", "label" }]` |
| `image` | `{ url, alt }` | |
| `gallery` | a list of `{ url, alt }` | `maxItems` |
| `list` | a list of objects with `itemFields` (no nested lists or galleries) | `itemLabel` (e.g. "Event"), `minItems`, `maxItems`, `itemFields` |

Every field takes `key` (camelCase), `label`, and optionally `help` and `required`.

**Blank is nil.** An empty string, an empty list and a missing value are all nil, so `{% if venue %}` hides a section the customer hasn't filled in. Required fields can be blank in a draft too, so give them a fallback: `{{ brideName | default: "Bride" }}`. A toggle that was never set is nil; to make it on by default, test `{% if showCountdown != false %}`.

### Changing a design later

**Replace HTML** in the dashboard is refused if any customer's invitation would stop validating. In practice:

- Adding fields is fine, and so are changes to labels, help text, sections, order and markup.
- Don't rename or remove a field, or change its type: customers' content is stored under the key.
- Don't make a field required, unless every published invitation already fills it in.

## Filters

Everything you output is HTML-escaped, including through `raw`. Standard Liquid filters work (`default`, `upcase`, `size`, `split`, `date`, `first`, …), plus:

| Filter | Example | Output |
|---|---|---|
| `format_date` | `{{ weddingDate \| format_date }}`, or with `"medium"`, `"short"`, `"compact"` | Sunday, 14 February 2027 · 14 February 2027 · Sun, 14 Feb · 14 Feb 2027 |
| `date_part` | `{{ weddingDate \| date_part: "weekday" }}`: `day`, `dd`, `mm`, `month`, `mon`, `year`, `weekday` | Sunday |
| `format_time` | `{{ startTime \| format_time }}` | 6:30 PM |
| `tel_href` | `<a href="{{ phone \| tel_href }}">` | tel:9812345678 |
| `mailto_href` | `<a href="{{ email \| mailto_href }}">` | mailto:… |
| `safe_url` | `<a href="{{ link \| safe_url }}">` | the link, or nothing if it isn't http(s) |
| `initials` | `{{ brideName \| initials: groomName }}` | A & K |
| `or` | `{{ title \| or: "Save the date" }}` | the value, or the fallback |
| `asset_url` | `{{ 'arch.webp' \| asset_url }}` | the uploaded file's URL |

## Assets

Upload files under **Assets** on the design's page, and reference them by name: `{{ 'arch.webp' | asset_url }}`. The checker warns you about names that aren't uploaded yet.

- Names: letters, digits, `.`, `-`, `_`, with an extension. Re-uploading a name replaces the file.
- Types and limits: images (png, jpg, webp, avif, gif) 5 MB, svg 1 MB, fonts (woff2, woff, ttf, otf) 2 MB, audio (mp3, m4a, ogg) 10 MB, video (mp4, webm) 20 MB, js/css 1 MB. At most 60 files per design.
- `thumbnail.webp` (or `.png`, `.jpg`, `.avif`) becomes the catalog picture. Use 4:5, about 800×1000.
- URLs change when the content changes, so files are cached forever.

## Scripts

JavaScript is allowed: countdowns, music buttons, scroll animations, galleries. Scripts read the content from `#wc-data`, which holds the same values as the placeholders:

```html
<div id="countdown"></div>
<script>
  const data = JSON.parse(document.getElementById('wc-data').textContent);
  // data.weddingDate, data.events, … and data.wc.mode: "live", "sample" or "preview"
  if (data.weddingDate) {
    const days = Math.ceil((Date.parse(data.weddingDate) - Date.now()) / 864e5);
    if (days > 0) document.getElementById('countdown').textContent = days + ' days to go';
  }
</script>
```

When writing customer text into the page from a script, use `textContent`, never `innerHTML`.

Pages run in a sandbox. What's allowed:

- Inline scripts and styles, and files from your assets.
- Google Fonts (`fonts.googleapis.com` / `fonts.gstatic.com`).
- Embedded Google Maps, YouTube (including youtube-nocookie) and Vimeo frames.
- Links that open in a new tab (`target="_blank"`).

What's blocked:

- `fetch`/XHR and any other network request.
- Forms.
- Cookies and storage, because the page has no origin of its own.
- Scripts or images from other sites. Upload copies as assets instead.

## What the platform adds

You don't need to write any of this yourself:

- The security policy and the content (`#wc-data`), at the start of `<head>`.
- On live invitations: the page title, description, link-preview (Open Graph) tags, canonical URL and `robots` tag, taken from `share`. Your own `<title>` stays as a fallback for the editor.
- A small "Make your own invitation" link at the end of `<body>` on live invitations.
- In the editor preview, a script that keeps the scroll position while the customer types.

## Starter designs (this folder)

Each starter design is `templates/<slug>/template.html` plus `templates/<slug>/assets/`. The folder name is the slug.

- `pnpm templates:check` validates them without a database.
- `pnpm db:seed` syncs them. The HTML, schema, sample content, share text and assets are always updated. Catalog details are copied only when the design is first created, so the admin's edits stick, unless you set `SEED_RESET_CATALOG=1`.

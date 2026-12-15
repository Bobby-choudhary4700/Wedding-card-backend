# Online Wedding Invitations — Project Plan

_Last updated: 2026-11-23_

> This file is copied in both repos (`Wedding-Card` and `Wedding-card-backend`). When you update one copy, update the other too.

> **Status (2026-11-23):** phases 0–8 are built, tested and committed on the `phase-8-admin` branch of both repos. Not pushed and not deployed yet. **For the current state, open items and next steps, read [HANDOFF.md](HANDOFF.md) first.** What remains is in [§12](#12-whats-next).

## 1. Product summary

A website that sells **editable online wedding invitation templates**. Couples pick a template, pay once through Razorpay, fill in their details (names, dates, events, photos, colours) in an editor with a live preview, and publish a hosted invitation page they can share with guests.

**Roles**
- **User:** browses, buys, edits and publishes invitations, and manages them from a dashboard.
- **Admin:** manages the catalog (names, prices, visibility), orders and refunds, customers and invitation links in the admin app (its own site since Phase 11), and adds new designs there as single HTML pages (Phase 9).

**Repos**
- Frontend: `Wedding-Card` (Next.js)
- Backend: `Wedding-card-backend` (NestJS + PostgreSQL + Cloudflare R2)
- Admin app: `Trackbud-admin` folder, GitHub repo `WedingCard-admin` (Vite + React SPA on Cloudflare Workers, Phase 11)

---

## 2. Open decisions

These defaults are what the plan is built on. Change any of them before the phase that depends on it.

| # | Decision | Default in this plan | Affects |
|---|---|---|---|
| 1 | Pricing model | One-time payment per template, unlimited edits, no expiry | Phase 4 |
| 2 | Output | Hosted invite page, since Phase 9 on its own subdomain `https://<slug>.<invite host>/` (no HTML download) | Phase 6, 9 |
| 3 | Pay before or after editing | **Pay first, then edit** (your original flow). Alternative: edit free and pay to publish | Phase 4–5 |
| 4 | Who builds templates | Developers write them as React components | Phase 2 |
| 5 | Currency | INR only | Phase 4 |
| 6 | Google login | Yes, alongside email/password | Phase 1 |
| 7 | Email provider | SMTP through Nodemailer (provider can be swapped) | Phase 1 |
| 8 | Hosting | **Decided:** frontend on Vercel, backend + Postgres on Render (Singapore) | Phase 7 |

---

## 3. User flow

```
Landing (/)
  └─► Browse templates (/templates)
        └─► Template detail (/templates/[slug])  — live preview with sample data
              └─► [Buy]
                    ├─ logged out → /login?next=/dashboard/checkout/[slug]
                    │                (signup / Google also keep ?next)
                    └─ logged in  → /dashboard/checkout/[slug]
                                        └─► Razorpay Checkout popup
                                              └─► payment verified on the server
                                                    └─► Invitation created
                                                          └─► Editor (/dashboard/invitations/[id]/edit)
                                                                └─► Publish → https://<slug>.<host>/
```

The dashboard (`/dashboard`) lists the user's invitations (drafts and published) and their orders, with a link back to browse.

---

## 4. Architecture

```
Browser ──► Next.js (Wedding-Card)
              │  /api/*  rewrite (same-origin, so cookies just work)
              ▼
           NestJS (Wedding-card-backend) ──► PostgreSQL (Prisma)
              │                          ──► Cloudflare R2 (presigned URLs)
              │                          ──► Razorpay API
              ◄── Razorpay webhook (/webhooks/razorpay)

Admin's browser ──► Admin app (Trackbud-admin: static SPA on a Cloudflare Worker)
              │  /api/*  proxied by the Worker (same-origin again)
              ▼
           NestJS (same API; /v1/admin/* needs the ADMIN role)
              │  after design changes: POST <website>/internal/catalog-revalidate
              ▼
           Next.js expires its catalog cache (tag "templates")

Browser ──► R2 (direct upload with presigned PUT; files served from the CDN domain)
```

### 4.1 Template system (the core idea)

Since Phase 9 a design is **one HTML page** (a Liquid template) stored in `Template.html`, with its files in `TemplateAsset`. The page carries a manifest block with the editable fields (`schema`), sample content (`defaultData`), share text and catalog defaults. Admins add designs in the dashboard; the starter designs live in the backend's `templates/<slug>/`. Details, format and security model: Phase 9 below and the backend's `templates/README.md`.

A user's invitation stores only `data` (JSON). The **generic editor** reads the schema, builds the form, and shows the page rendered by the API from the draft beside it. The backend validates `data` against the schema on every save, and renders pages (sandboxed) for the catalog, the editor and guests.

**Schema format (v1):**

```json
{
  "version": 1,
  "sections": [
    {
      "id": "couple",
      "label": "Couple",
      "fields": [
        { "key": "brideName", "type": "text", "label": "Bride's name", "required": true, "maxLength": 60 },
        { "key": "groomName", "type": "text", "label": "Groom's name", "required": true, "maxLength": 60 },
        { "key": "coverPhoto", "type": "image", "label": "Cover photo" }
      ]
    },
    {
      "id": "events",
      "label": "Events",
      "fields": [
        {
          "key": "events", "type": "list", "label": "Events", "maxItems": 8,
          "itemFields": [
            { "key": "name",  "type": "text", "label": "Event name" },
            { "key": "date",  "type": "date", "label": "Date" },
            { "key": "time",  "type": "time", "label": "Time" },
            { "key": "venue", "type": "textarea", "label": "Venue" },
            { "key": "mapUrl","type": "url",  "label": "Google Maps link" }
          ]
        }
      ]
    },
    {
      "id": "theme",
      "label": "Theme",
      "fields": [
        { "key": "primaryColor", "type": "color", "label": "Primary colour" },
        { "key": "font", "type": "select", "label": "Font", "options": ["Playfair", "Cormorant", "Great Vibes"] }
      ]
    }
  ]
}
```

Field types for v1: `text`, `textarea`, `date`, `time`, `url`, `color`, `select`, `image`, `gallery`, `list`, `toggle`.

### 4.2 Auth

- Email/password (argon2id via `@node-rs/argon2`) with email verification, forgot password and reset password. Google sign-in uses the OAuth authorization-code flow with PKCE and a `state` check, implemented directly (no passport).
- **Access token:** an HS256 JWT (`{ sub, role, sid }`) that lasts 15 minutes, in the `access_token` cookie. Its cookie expires with it.
- **Refresh token:** an opaque `<sessionId>.<secret>` that lasts 30 days, in the `refresh_token` cookie. Only a SHA-256 of the secret is stored in `Session`. It rotates on every refresh. An old secret presented after a 30-second grace window counts as theft and revokes the session. Inside the window, concurrent refreshes (parallel page loads) get a new access token without rotating again, so no valid cookie is orphaned.
- Both cookies are httpOnly, SameSite=Lax, `Path=/`, and Secure in production. SameSite=Lax plus a JSON-only API is the CSRF defence.
- **Password reset** signs out every device. Reset and verification links are single-use, stored hashed, and expire after 1 hour and 24 hours respectively. Forgot-password always returns 204, so it never reveals whether an email is registered.
- `JwtAuthGuard` and `RolesGuard` are global. Opt out with `@Public()`, restrict with `@Roles('ADMIN')`, and get the user with `@CurrentUser()`. A role change applies from the user's next sign-in, because the role lives in the access token.
- **Frontend `proxy.ts`** (Next 16's replacement for `middleware.ts`) runs on every page. When the access cookie has expired but a refresh cookie exists, it refreshes server-side and injects the new cookies into the same request. It redirects `/dashboard/*` to `/login?next=…` when there's no session. It signs out only on a 401 from the API, never because the API is having trouble. Pages re-check with `requireUser()`.
- **Rate limits** (`@nestjs/throttler`, per IP, in-memory): 300 requests a minute for any route; 10 a minute for each sensitive auth route; 30 a minute for refresh; 3 a minute for resend-verification. `TRUST_PROXY` makes `req.ip` the real client behind Next.js or a load balancer.
- **Email:** sent over SMTP with nodemailer (`SMTP_URL`). Without SMTP (local development), emails and their links are printed to the API log. SMTP is required in production.

### 4.3 Payments (Razorpay)

1. `POST /orders { templateSlug }`. The server looks up the price (the sale price while an admin-set discount is on: `effectivePrice()`, Phase 12), creates a Razorpay order, stores an `Order(status=CREATED)`, and returns `{ orderId, razorpayOrderId, amount, currency, keyId }`.
2. The frontend opens Razorpay Checkout.js with those values.
3. On success, the frontend calls `POST /orders/verify { razorpayOrderId, razorpayPaymentId, razorpaySignature }`. The server checks `HMAC_SHA256(order_id|payment_id, key_secret)`, marks the order `PAID`, and creates the `Invitation` filled with `defaultData`. It returns `invitationId`.
4. `POST /webhooks/razorpay` handles `payment.captured` / `payment.failed` and is verified against the raw body with the webhook secret. It is the backup path if the user closes the tab before step 3.
5. Steps 3 and 4 are idempotent: a unique constraint on `Invitation.orderId` plus a transaction means a paid order produces one invitation, however many times it is processed.
6. **Refunds** (Phase 8): an admin refunds a paid order in full from `/admin/orders/:id`. `POST /admin/orders/:id/refund` calls Razorpay with `X-Refund-Idempotency: wc-refund-<orderId>`, so retries and double clicks create one refund. `OrdersService.completeRefund` then marks the order `REFUNDED` and deletes its invitation and photos, exactly once. The `refund.created` / `refund.processed` webhooks do the same for refunds made in the Razorpay dashboard (full refunds only); `refund.failed` is logged as an error.

### 4.4 Media (R2)

- The browser compresses and resizes the image (to WebP, longest side 2000 px).
- `POST /media/uploads { invitationId, contentType, size }` creates an unconfirmed `Media` row and returns its id and a presigned PUT URL. The signature covers Content-Type and Content-Length. Only `image/jpeg|png|webp` up to 5 MB are allowed.
- The browser PUTs the file straight to R2.
- `POST /media/:id/confirm` checks the file arrived at the declared size and sets `confirmedAt`. A later cleanup job deletes uploads that were never confirmed.
- Key layout: `users/<userId>/invitations/<invitationId>/<mediaId>.<ext>`. Template assets use `templates/<templateId>/<sha12>-<name>` (new content, new key, cached forever).
- Files are served from a public custom domain on the bucket (`NEXT_PUBLIC_CDN_URL`).

### 4.5 SEO

- `/`, `/templates`, `/templates/category/[category]` and `/templates/[slug]` are prerendered and cached with `"use cache"` + `cacheLife` (Next 16 Cache Components, which replaces ISR), with `generateMetadata`, canonical URLs, and generated OG images.
- `sitemap.ts` lists all public pages and active templates. `robots.ts` blocks `/dashboard`, `/api` and `/i`.
- JSON-LD: `Organization` on the landing page, `Product` (name, image, price in INR) on template pages, `BreadcrumbList` on catalog pages.
- Published invites are `noindex` by default, with an optional per-invitation setting to allow indexing.
- Performance: `next/image`, `next/font`, and a minimal client JS bundle on public pages.

---

## 5. Data model

> The source of truth is `prisma/schema.prisma` in the backend (its comments explain each field). This is a summary of what exists, not a second copy.

| Model | Purpose | Notes |
|---|---|---|
| `User` | An account | `role` (`USER`/`ADMIN`), optional `passwordHash` (Google-only accounts), `googleId`, `emailVerified`, optional `phone`, `deletedAt` (anonymised; the row stays for its orders), `suspendedAt`/`suspendedReason`/`suspendedById`, `lastSeenAt` (at most hourly) |
| `Session` | One signed-in device | Hashed refresh secret, plus `previousTokenHash`/`rotatedAt` for race-safe rotation; `expiresAt`, `lastUsedAt` |
| `VerificationToken` | Email-verify, password-reset and email-change links | `type` enum (`EMAIL_VERIFY`/`PASSWORD_RESET`/`EMAIL_CHANGE`, with `newEmail`), hashed, single-use (`usedAt`) |
| `TemplateAsset` | A file a design uses | `templateId`, `name` (unique per design), `key`, `mimeType`, `sizeBytes` |
| `Template` | A design for sale | `slug`, `html` (the page with its manifest), `category`, `priceInPaise` (the usual price), optional discount (`discountPercent` 1–90, `discountStartsAt`, `discountEndsAt`), `schema` + `schemaVersion`, `defaultData`, optional `share` patterns, `isActive`, `sortOrder`, R2 `thumbnailKey`/`previewImageKeys` |
| `Order` | One purchase attempt | `amountInPaise` (what's charged, after any discount), `listPriceInPaise` + `discountPercent` when a discount applied, `status` (`CREATED`/`PAID`/`REFUNDED`), unique `razorpayOrderId`, `razorpayPaymentId` and `razorpayRefundId`; `refundedAt`, `refundedById`; `receiptNumber` (per financial year, via `ReceiptCounter`) and `paymentMethod` once paid |
| `AdminAction` | The admin activity log | `adminId` (kept: admins with log entries can't be hard-deleted), `action`, `targetType` + `targetId` (no foreign key, so entries outlive their target), `details` JSON (never secrets) |
| `Invitation` | A customer's invitation, one per paid order | Unique `orderId` and `slug`, `data` JSON, `status` (`DRAFT`/`PUBLISHED`), `allowIndex`, `publishedAt`; `disabledAt`, `disabledReason` (`ADMIN`/`ACCOUNT_SUSPENDED`), `disabledNote` (shown to the owner) and `disabledById` when the site team takes it offline |
| `Media` | An uploaded photo | Belongs to an invitation (cascade delete), unique storage `key`, `confirmedAt` set once the file arrives |
| `WebhookEvent` | Razorpay deliveries already processed | Keyed by `X-Razorpay-Event-Id` |

_Later: an `Rsvp` table (invitationId, guestName, phone, attending, guestCount, message)._

---

## 6. API (backend)

All routes are prefixed `/v1`. 🔓 = public, 🔒 = logged in, 👑 = admin.

**Auth**
| Method | Path | |
|---|---|---|
| POST | `/auth/register` | 🔓 |
| POST | `/auth/login` | 🔓 |
| POST | `/auth/refresh` | 🔓 (refresh cookie) |
| POST | `/auth/logout` | 🔓 (refresh cookie, so it works after the access token has expired) |
| GET | `/auth/me` | 🔒 |
| POST | `/auth/verify-email` | 🔓 |
| POST | `/auth/resend-verification` | 🔒 |
| POST | `/auth/forgot-password` | 🔓 |
| POST | `/auth/reset-password` | 🔓 |
| GET | `/auth/google`, `/auth/google/callback` | 🔓 |

**Templates**
| Method | Path | |
|---|---|---|
| GET | `/templates?category=&q=&sort=&page=` | 🔓 Each design's `price` is `{ amountInPaise, currency, discount }`: `amountInPaise` is what checkout charges now; `discount` is `{ listPriceInPaise, percent, endsAt }` while an offer is on, else null. The price sorts use the current price |
| GET | `/templates/categories` | 🔓 |
| GET | `/templates/:slug` | 🔓 (includes schema + defaultData) |
| GET | `/templates/:slug/page` | 🔓 the design rendered with its sample content (HTML, sandbox CSP, framable by the frontend only) |
| GET | `/admin/templates` | 👑 every design (hidden ones too) with paid-order counts, plus the category list |
| PATCH | `/admin/templates/:id` | 👑 catalog fields only: `name`, `description`, `category`, `tags`, `priceInPaise`, `isActive`, `sortOrder`, `seoTitle`, `seoDescription`, and the discount: `discountPercent` (1–90 or null, which also clears the dates), `discountStartsAt` / `discountEndsAt` (ISO times with offset, or null). 400 `VALIDATION_ERROR` with a field path for dates without a percent, an end not after the start or in the past, or a sale price under ₹1 (strict: anything else is a 400) |
| POST | `/admin/templates/check` | 👑 `{ html, templateId? }` → `{ ok, problems, warnings, manifest, assetNames }`. Nothing is saved |
| POST | `/admin/templates/preview` | 👑 `{ html, templateId?, data? }` → `{ html, warnings }`; 400 `TEMPLATE_INVALID` |
| POST | `/admin/templates` | 👑 `{ html, slug, name, description, category, tags?, priceInPaise }` → `{ id, slug }`. Created hidden; 409 `TEMPLATE_SLUG_TAKEN` |
| GET | `/admin/templates/:id` | 👑 catalog fields (the list too: plus `currentPriceInPaise` and `discountState`: `none`, `scheduled`, `active`, `ended`), `html`, `assets`, `missingAssets`, `paidOrders`, `invitations` |
| PUT | `/admin/templates/:id/html` | 👑 `{ html }`. 409 `TEMPLATE_INCOMPATIBLE` (lists invitations) if existing content would stop validating |
| DELETE | `/admin/templates/:id` | 👑 409 `TEMPLATE_HAS_ORDERS` if it was ever ordered |
| PUT | `/admin/templates/:id/assets/:name` | 👑 raw file body; type from the extension (images, fonts, audio, video, js, css), ≤ 60 per design. `thumbnail.*` becomes the catalog picture |
| DELETE | `/admin/templates/:id/assets/:name` | 👑 |

**Orders & payments**
| Method | Path | |
|---|---|---|
| POST | `/orders` | 🔒 `{ templateSlug }` → Checkout.js options. The price comes from the DB (after any discount, by the server's clock), and an unpaid order with the same amount is reused for 30 min. Orders (here, `/orders/:id` and the admin's) carry `listPriceInPaise` and `discountPercent`. 503 `PAYMENTS_UNAVAILABLE` without keys |
| POST | `/orders/verify` | 🔒 `{ razorpayOrderId, razorpayPaymentId, razorpaySignature }` → `{ orderId, status, invitationId }`. Idempotent |
| GET | `/orders`, `/orders/:id` | 🔒 owner |
| POST | `/webhooks/razorpay` | 🔓 Raw-body HMAC, deduped by `X-Razorpay-Event-Id`; handles `payment.captured`/`order.paid` (amount-checked) and `refund.created`/`refund.processed`/`refund.failed` |

**Admin** (👑 every route; responses are `no-store`)
| Method | Path | |
|---|---|---|
| GET | `/admin/stats` | Gross, refunded and net revenue; sales per day for 30 days (India time); sales by design; customers (total, new in 30 days and this month, active in 30 days, suspended); invitations (`total`, `live`, `drafts`, `disabled`) |
| GET | `/admin/orders?status=&q=&page=` | `status`: `completed` (default: paid + refunded), `paid`, `refunded`, `abandoned`, `all`. `q` matches email, name, order/payment/refund IDs |
| GET | `/admin/orders/:id` | With customer, design and invitation |
| POST | `/admin/orders/:id/refund` | Full refund (see §4.3). 409 `ORDER_NOT_REFUNDABLE` unless paid; repeat calls return the refunded order |
| GET | `/admin/users?status=&sort=&q=&page=`, `/admin/users/:id` | `status`: `all`, `active`, `suspended`, `unverified`, `deleted`, `admins`; `sort`: `joined`, `lastSeen`, `spent`; the list has `counts` per status. Detail: suspension, devices, orders, invitations, the newest log entries |
| GET | `/admin/users/export.csv?status=&sort=&q=` | Every matching customer as CSV (logged) |
| POST | `/admin/users/:id/suspend`, `/reactivate`, `/sign-out-everywhere`, `/password-reset`, `/resend-verification` | Suspend takes `{ reason, takeLinksOffline? }` (reason 3–500 characters, emailed to them; `takeLinksOffline` default false). Reactivate puts back online only the links the suspension took offline. 409 `CANNOT_SUSPEND_ADMIN`; 400 `CANNOT_TARGET_SELF`; sign-out answers `{ count }` |
| PATCH | `/admin/users/:id/role` | `{ role }`; 400 `CANNOT_CHANGE_OWN_ROLE`, 409 `LAST_ADMIN`, 409 `ACCOUNT_SUSPENDED` |
| GET | `/admin/activity?admin=&targetType=&targetId=&page=` | The admin activity log, newest first, with a label for each target |
| DELETE | `/admin/users/:id` | Deletes invitations, photos, sessions and links, anonymises the user, keeps orders. 409 `CANNOT_DELETE_ADMIN`, 400 `CANNOT_DELETE_SELF` |
| GET | `/admin/invitations?status=&q=&template=&page=` | `status`: `all`, `live` (published, not offline), `draft`, `disabled`; `q` matches the link (a pasted URL works), title, owner email or name; `template` is a design slug. With `counts` per status and the `designs` list |
| GET | `/admin/invitations/:id`, `/admin/invitations/:id/preview` | Detail: owner, design, order, who took it offline and why, its log entries. Preview: `{ html }` of the saved content (also for offline links) |
| POST | `/admin/invitations/:id/disable`, `/enable` | 204. Disable takes `{ note }` (3–500 characters, emailed to the owner); drafts can be disabled too; 409 `ALREADY_DISABLED`. Enable on a link that's online does nothing. Both are logged and email the owner |

**Account** (🔒, the caller's own account only; Phase 10b)
| Method | Path | |
|---|---|---|
| PATCH | `/users/me` | `{ name?, phone? }` |
| POST | `/users/me/email` | `{ newEmail, password? }` → confirmation link to the new address; 409 `EMAIL_TAKEN` |
| POST | `/users/me/password` | `{ currentPassword?, newPassword }`; signs out other devices |
| GET | `/users/me/sessions` | Signed-in devices |
| DELETE | `/users/me/sessions/:id` | Sign out one device |
| POST | `/users/me/sessions/revoke-others` | Sign out every other device |
| POST | `/users/me/email/confirm` | `{ token }`, public: the link from the email; changes the email and notifies the old address |
| DELETE | `/users/me` | `{ confirmEmail, password? }`; self-service deletion, refused for admins |

**Invitations**
| Method | Path | |
|---|---|---|
| GET | `/invitations` | 🔒 (mine) |
| GET | `/invitations/:id` | 🔒 owner |
| POST | `/invitations/:id/preview` | 🔒 owner. `{ data }` (unsaved, ≤ 200 kB) → `{ html }` for the editor's sandboxed preview |
| PATCH | `/invitations/:id` | 🔒 owner. `{ title?, data?, baseUpdatedAt? }`; draft validation, own photos only, ≤ 200 kB, 409 `STALE_INVITATION` if `baseUpdatedAt` is outdated |
| PATCH | `/invitations/:id/slug` | 🔒 owner. Checks the slug is unique and not reserved (409 `SLUG_RESERVED`: `www`, `api`, `admin`, …); 409 `INVITATION_DISABLED` while taken offline |
| GET | `/invitations/slug-available?slug=` | 🔒 `{ slug, available, reason? }`; your own current link counts as available |
| POST | `/invitations/:id/publish`, `/unpublish` | 🔒 owner. Publish: 409 `INVITATION_DISABLED` while taken offline. Invitations carry `disabled` (`{ at, reason, note }`, or null) |
| GET | `/public/invitations/:slug` | 🔓 published only (JSON, for the OG image); 410 `INVITATION_DISABLED` if taken offline |
| GET | `/public/invitations/:slug/page` | 🔓 the published invitation as HTML, with its sandbox CSP and share tags; 410 `INVITATION_DISABLED` if taken offline |

**Media**
| Method | Path | |
|---|---|---|
| POST | `/media/uploads` | 🔒 owner of invitation. `{ invitationId, contentType, size }` → upload URL (R2 presigned, or local in dev). JPEG/PNG/WebP, ≤ 5 MB, ≤ 60 per invitation |
| POST | `/media/:id/confirm` | 🔒 owner. Checks the file arrived at the declared size → `{ id, url }` |
| DELETE | `/media/:id` | 🔒 owner |
| PUT | `/media/local/:id?token=` | 🔓 dev only: the local stand-in for the R2 PUT (HMAC token) |
| GET | `/media/files/*key` | 🔓 dev only: serves confirmed local uploads and template assets |

Every state-changing request whose `Origin` header isn't `FRONTEND_URL` or `ADMIN_URL` gets 403 `FORBIDDEN_ORIGIN` (requests without `Origin`, such as webhooks and server calls, pass).

**Ops:** `GET /health` 🔓

---

## 7. Frontend routes

| Route | Rendering | Notes |
|---|---|---|
| `/` | Static | Landing page: hero, featured templates, how it works, FAQ, testimonials |
| `/templates` | Prerendered + cached | Grid with category filter and search |
| `/templates/category/[category]` | Prerendered + cached | Category landing pages for SEO |
| `/templates/[slug]` | Prerendered + cached | Gallery, live preview, price, Buy button |
| `/templates/[slug]/preview` | Prerendered + cached | Full-screen demo with sample data |
| `/login`, `/signup`, `/forgot-password`, `/reset-password`, `/verify-email` | Client | All keep the `?next=` redirect |
| `/confirm-email` | Client | Opened from the "confirm your new email" link |
| `/dashboard` | Dynamic, noindex | My invitations; the dashboard tabs (Invitations · Orders & receipts · Profile · Security) |
| `/dashboard/checkout/[slug]` | Dynamic, noindex | Order summary + Razorpay |
| `/dashboard/invitations/[id]/edit` | Client, noindex | Editor playground |
| `/dashboard/orders` | Dynamic, noindex | "Orders & receipts": every paid or refunded order with payment method and totals |
| `/dashboard/orders/[id]` | Dynamic, noindex | Printable receipt ("Download PDF" = the print dialog) |
| `/dashboard/account` | Dynamic, noindex | Profile (name, phone, email change) |
| `/dashboard/account/security` | Dynamic, noindex | Password, signed-in devices, delete account |
| `/admin/*` | Redirect (307) | Old admin links: sent to the admin app at the same path without `/admin` (Phase 11) |
| `/internal/catalog-revalidate` | Route handler (POST) | Called by the API after design changes (bearer `CATALOG_REVALIDATE_SECRET`); expires the catalog cache. 404 when no secret is set |
| `https://<slug>.<invite host>/` | Route handler (`app/invite-page/[slug]`, via `proxy.ts`), noindex default | The published invitation, streamed from the API |
| `/i/[slug]` | Redirect | Old links redirect to the subdomain |
| `/invite-og/[slug]` | Route handler | The share picture (og:image) of a published invitation |

**Editor playground**
- **Desktop:** a form panel on the left, built from the schema sections as an accordion, and a live preview on the right with a mobile/desktop toggle. **Mobile:** tabs to switch between Edit and Preview.
- Autosave 1.2 seconds after the user stops typing (debounced `PATCH`), with a "Saved / Saving…" indicator.
- Image fields use compress → presign → upload → confirm, with a progress bar.
- A Publish dialog lets the user pick a slug (with an availability check), then shows a copy-link button and WhatsApp share.

**Admin app routes** (`Trackbud-admin`, a client-rendered SPA, all noindex; signed out → `/login`, non-admins see an explanation)

| Route | Notes |
|---|---|
| `/login` | Admin sign-in (email and password; password resets happen on the website) |
| `/` | Overview: stat tiles, 30-day sales chart with a table view, sales by design |
| `/orders`, `/orders/:id` | Orders with status filters and search; detail with refund |
| `/users`, `/users/:id` | Customers: filters, sort, search, CSV; account actions (suspend, reactivate, sign out everywhere, emails, role, delete) |
| `/templates`, `/templates/new`, `/templates/:id` | Designs: catalog fields, add a design (paste or open HTML, check, preview, create), replace the page, files and catalog picture, delete |
| `/invitations`, `/invitations/:id` | Invitation links: live/draft/offline filters, take offline / put back online, sandboxed preview |
| `/activity` | The admin activity log |
| `/account` | My account (the name in the header): the admin's own email (confirmed through a link) and password (Phase 11b) |

---

## 8. Environment variables

**Backend `.env`** (see `.env.example` for comments)
```
NODE_ENV=development
PORT=4000
FRONTEND_URL=http://localhost:3000
ADMIN_URL=http://localhost:5173   # the admin app's URL: allowed by CORS and the Origin check (empty = no admin app)
CATALOG_REVALIDATE_SECRET=  # ≥ 32 chars, same value as the website's; empty = catalog changes show within minutes
TRUST_PROXY=loopback
LOG_FORMAT=                 # json | text (empty = json in production)
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/wedding
JWT_ACCESS_SECRET=          # ≥ 32 random chars (refresh tokens are opaque, so no refresh secret)
JWT_ACCESS_TTL_SECONDS=900
REFRESH_TTL_DAYS=30
COOKIE_SECURE=              # defaults to true in production
ADMIN_EMAIL=                # used only by pnpm db:seed
ADMIN_PASSWORD=
SMTP_URL=                   # e.g. smtps://user:pass@smtp.example.com:465 (empty = log emails)
MAIL_FROM=Wedding Card <no-reply@localhost>
GOOGLE_CLIENT_ID=           # optional; redirect URI = FRONTEND_URL + /api/v1/auth/google/callback
GOOGLE_CLIENT_SECRET=
# Later phases:
RAZORPAY_KEY_ID=
RAZORPAY_KEY_SECRET=
RAZORPAY_WEBHOOK_SECRET=
R2_ACCOUNT_ID=
R2_ACCESS_KEY_ID=
R2_SECRET_ACCESS_KEY=
R2_BUCKET=
R2_PUBLIC_URL=
INVITE_HOST=                # invitations at https://<slug>.<host> (empty = FRONTEND_URL's host without www.)
TEMPLATES_DIR=templates     # starter designs for pnpm db:seed / templates:check
```

**Frontend `.env.local`**
```
NEXT_PUBLIC_SITE_URL=http://localhost:3000
API_URL=http://localhost:4000      # used by the /api rewrite and server components
NEXT_PUBLIC_CDN_URL=
NEXT_PUBLIC_INVITE_HOST=           # must match the API's INVITE_HOST
NEXT_PUBLIC_ADMIN_URL=http://localhost:5173   # the admin app: the header's Admin link and the /admin redirect
CATALOG_REVALIDATE_SECRET=         # same value as the API's
```

**Admin app** (`Trackbud-admin`): `.env.local` for the build (public values only) and `.dev.vars` / the Worker's variables for the proxy
```
VITE_SITE_URL=http://localhost:3000    # the website (links to designs, "Open the website")
VITE_SITE_NAME=Wedding Card
VITE_INVITE_HOST=                       # must match the API's INVITE_HOST (empty = the site host without www.)
API_URL=http://localhost:4000           # where /api/* goes: the Vite dev server and the Worker (wrangler.jsonc vars or the dashboard)
```

---

## 9. Build phases

Each phase ends with something working that can be demoed. Tick tasks off as they're done.

### Phase 0 — Project setup ✅ (2026-11-21)
- [x] Backend: scaffold NestJS 12 (pnpm, strict TS, oxlint + Prettier, Vitest), `ConfigModule` with Zod env validation, global Zod validation pipe, error-format filter, `/v1` versioning, `/health` (checks the DB)
- [x] Backend: `docker-compose.yml` (Postgres 18), Prisma 7 setup (`prisma.config.ts`, driver adapter), `PrismaService`
- [x] Backend: `.env.example`, README with setup steps
- [x] Frontend: scaffold Next.js 16 (App Router, TS, Tailwind 4, shadcn/ui), `/api/*` rewrite to `API_URL`, base layout (header, footer, skip link), fonts, wedding colour tokens, env validation
- [x] Frontend: `.env.example`, README
- [x] Fill in the **Commands** section of CLAUDE.md
- [x] `pnpm test:e2e` passes against the local Postgres

> **Note:** the first Prisma migration ships with the `User` model in Phase 1. A migration with no models would be empty.

### Phase 1 — Authentication & roles ✅ (2026-11-21)
- [x] User, Session and VerificationToken models + migration (`prisma/migrations/20261121000000_auth`)
- [x] Register / login / logout / refresh with httpOnly cookies and race-safe refresh rotation with reuse detection
- [x] Global JWT guard + `@Public()`, `RolesGuard` + `@Roles()`, `@CurrentUser()`
- [x] Email verification + forgot/reset password (Mail module, SMTP or log)
- [x] Google OAuth (code flow + PKCE; turned on by setting `GOOGLE_CLIENT_ID`/`SECRET`)
- [x] Throttling on auth routes
- [x] Seed one admin user from env (`pnpm db:seed`)
- [x] Frontend: login, signup, forgot/reset and verify pages; `?next=` handling with safe-redirect check; `proxy.ts` protecting `/dashboard` and silently refreshing; `getCurrentUser()`/`requireUser()` server helpers; placeholder dashboard
- [x] e2e tests written (`test/auth.e2e-spec.ts`: register, login, me, refresh rotation, reuse and races, logout, verify, reset, roles, Google redirects, rate limit)
- [x] `pnpm test:e2e` passes against the real database

> **Deviations:** there's no client-side `useMe` (TanStack Query) hook yet. The user is read on the server with `getCurrentUser()` inside `<Suspense>`, which is what Next 16 Cache Components recommends. TanStack Query arrives with the editor (Phase 5), when there's client data to cache. Login is allowed before email verification; Phase 4 decides whether checkout requires a verified email.

### Phase 2 — Template system ✅ (2026-11-21)
- [x] Template model + migration (`prisma/migrations/20261121010000_templates`)
- [x] Schema format v1: Zod definition for the schema itself (`template-schema.ts`), plus `schemaToZod(schema, 'draft' | 'publish')`. Drafts allow blanks; publish enforces required fields and minItems. Links must be http(s) and images https or same-site.
- [x] `GET /templates` (filter, search, sort, paginate), `/templates/categories`, `/templates/:slug`. Public, with Cache-Control headers.
- [x] R2 storage service (S3 client, presigned PUT with signed content type/length, public URL helper). Optional until Phase 5.
- [x] Seed syncs templates from the frontend manifests (validated first), and uploads thumbnails to R2 when R2 is configured. Plus `pnpm templates:check`.
- [x] Frontend: template registry with lazy loading and **2 original starter templates**: *Royal Marigold* (Indian, ₹1,499) and *Sage & Linen* (minimal, ₹999). Mobile-first, with CSS scroll animations and a countdown.
- [x] Frontend: `<TemplateRenderer componentKey data />` with a fallback for unknown keys, plus dev-only previews at `/dev/templates`
- [x] Migrations applied, `pnpm db:seed` synced both templates, and `pnpm test:e2e` passes (34 tests: app, auth, templates)
- [ ] Look at both templates in a browser on phone and desktop widths (not yet seen visually)

> **Changes from the plan:** manifests (schema, sample data, price) live **next to the component in the frontend** instead of in a backend seed folder, so each template is one self-contained, previewable, type-checked unit. The backend still validates and stores them. There are no thumbnail images yet; they arrive in Phase 3 (screenshots of the live designs). Since Phase 8, the seed sets catalog fields (name, price, …) only when it creates a design; after that the admin dashboard owns them.

### Phase 3 — Public site & SEO ✅ (2026-11-21)
- [x] Landing page: hero, featured designs (live from the API), how it works, features, categories, FAQ (native `<details>`, FAQPage JSON-LD), closing CTA
- [x] `/templates` grid with category chips, search, sort and pagination (it works without JS); `/templates/category/[category]` pages
- [x] Template detail page: phone-frame preview (thumbnail poster, and the live design loads on tap), price, what's included, personalisable sections, a Buy button (→ `/dashboard/checkout/[slug]`, via /login when signed out) and more designs
- [x] Full-screen preview `/templates/[slug]/preview` (no site chrome; floating back/buy bar; `noindex` with its canonical pointing at the design page)
- [x] Per-page `generateMetadata` and canonical URLs, OG images (site plus one per design), `sitemap.xml`, `robots.txt`, JSON-LD (Organization, WebSite + SearchAction, FAQPage, ItemList, Product + Offer, BreadcrumbList)
- [x] Catalog thumbnails: `pnpm thumbnails` screenshots each design's preview in headless Chrome (true phone emulation) → `public/template-thumbnails/<key>.webp`
- [x] Checkout placeholder `/dashboard/checkout/[slug]` (signed in, shows the chosen design and price; payment comes in Phase 4)
- [x] Lighthouse (mobile, local production build): `/` 95/100/100/100, `/templates` 95/100/100/100, `/templates/royal-marigold` 94/100/100/100 (perf/a11y/best practices/SEO)

> **Notes:**
> - Site chrome moved into the `app/(site)` route group. Full-screen pages (previews, and `/i/[slug]` in Phase 6) live in `app/(bare)`.
> - Unknown designs and categories show the not-found page with `noindex`, but an HTTP **200**, not 404. This is expected with Cache Components: the shell is streamed before the lookup finishes. A hard 404 would need a slug check in `proxy.ts`. Revisit if analytics need real 404s.
> - Back/forward cache is off on all pages, because the header's account button reads cookies (the HTML is `no-store`). Moving that button to the client would enable it. It's low priority.
> - When the API is down, catalog pages render "couldn't load" states cached with the short `minutes` profile, and builds fall back to the local manifests for static params. (Fixed in Phase 4: a `seconds` profile made routes dynamic during prerendering and failed builds while the API was down. Verified by building against an unreachable API.)

### Phase 4 — Purchase & Razorpay ✅ (2026-11-21; a real test-mode payment is waiting on your Razorpay keys)
- [x] Order, Invitation and WebhookEvent models + migration (`20261121020000_orders`). Invitation moved here from Phase 5, because a paid order has to create one.
- [x] `POST /orders` (price from the DB, unpaid order reused for 30 min), `POST /orders/verify` (HMAC check, idempotent), `GET /orders`, `GET /orders/:id`
- [x] Fulfilment in one transaction with a conditional update: exactly one invitation per paid order, even with concurrent verify and webhook calls
- [x] `POST /webhooks/razorpay` (raw-body signature check, dedupe by event id, amount and currency check)
- [x] The paid order creates an Invitation from `defaultData` with a slug like `royal-marigold-k3x9p2qa`; `GET /invitations`, `GET /invitations/:id` (owner only)
- [x] Frontend: checkout page, Checkout.js loaded on demand, success → `/dashboard/invitations/[id]?welcome=1`, failure/cancel/unavailable states, and polling the order if verify can't be reached (the webhook completes it)
- [x] Dashboard lists invitations; `/dashboard/orders` shows paid orders
- [x] Order confirmation email
- [x] Tests: 15 e2e (bad signature, idempotent and concurrent verify, ownership, webhook dedupe, amount mismatch, unknown orders, 503 without keys, DB price) and 6 unit; plus a browser run of the whole flow with only the Razorpay popup stubbed
- [x] **Your step:** add Razorpay **test** keys to the backend `.env` and make one test payment. Done 2026-12-07: a browser run through the real Razorpay test checkout (Netbanking demo bank) — "Success" made the order PAID (captured automatically) and opened the editor; "Failure" left it unpaid with Razorpay's retry screen
- [ ] **Your step:** register the webhook (needs the deployed site or a tunnel), and sort out refunds: Razorpay answers "invalid request sent" to every refund of a captured test payment, even an empty-body one, so it's an account setting (see HANDOFF.md §5)

> **Notes:** Razorpay is called with `fetch` (one endpoint, no SDK). Payments are treated as complete when the checkout signature is valid, so turn on **automatic capture** in the Razorpay dashboard, or authorised payments get refunded. Failed payment attempts are only logged, because the customer can retry on the same order; REFUNDED arrived with refunds in Phase 8. Login doesn't require a verified email to buy (less friction); receipts go to the account email.

### Phase 5 — Editor playground ✅ (2026-11-21; R2 uploads untested until R2 is configured)
- [x] Media model + migration (`20261121030000_media`)
- [x] `PATCH /invitations/:id`: draft validation against the design schema, photos limited to the owner's uploads, 200 kB cap, conflict check (`baseUpdatedAt` → 409); `GET /invitations/:id` now includes the schema
- [x] Media uploads / confirm / delete. R2 presigned PUT when configured; **in development without R2, a local-disk driver with the same flow** (HMAC-signed upload URL, size and type enforced while streaming, only confirmed files served). Production requires R2.
- [x] Frontend: schema-driven form generator for every v1 field type (text, textarea, date, time, url, colour, toggle, select, image, gallery, list with add/remove/reorder)
- [x] Live preview in an iframe at real device widths (phone 390 / desktop 1280, scaled to fit), updated over `postMessage` as you type; phone layout uses Edit/Preview tabs
- [x] Debounced autosave (1.2 s) with status (saved / saving / fix fields / reconnecting / changed in another tab) and a warning when leaving with unsaved changes
- [x] Photo upload: in-browser resize (≤ 2000 px) and WebP re-encoding → upload URL → PUT with progress → confirm
- [x] After payment, customers land straight in the editor (`/dashboard/invitations/[id]/edit?welcome=1`)
- [x] Tests: 10 e2e (saves, validation, foreign photos, stale saves, ownership, full upload flow, bad token, wrong type, oversize, unconfirmed files) and 11 unit (tokens, path traversal, URL rules, image discovery, plain-language messages); browser run of the editor (16 checks, including a real photo upload)
- [ ] **Your step (before production):** configure R2 (see the backend README, including the bucket's CORS rule) and try one upload

> **Notes:** Removing a photo from an invitation doesn't delete the file yet; orphaned and unconfirmed uploads are cleaned up by the scheduled job in Phase 7. The editor's custom photo URL rule means customers can't hotlink external images or reuse another customer's photos.

### Phase 6 — Publish & share ✅ (2026-11-21)
- [x] Link (slug) availability check + change (3–60 chars, lowercase, single hyphens; 409 `SLUG_TAKEN`); publish (publish-mode validation, field errors) and unpublish; republishing keeps the first publish date
- [x] Saving a published invitation uses publish-mode validation, so a live invitation never shows blanks
- [x] `GET /public/invitations/:slug` (published only, nothing about the owner, `max-age=0`)
- [x] Manifests gain an optional `share` block (`title`, `description`, `slug` patterns from field keys), validated by `templates:check` and stored in `Template.share` (migration `20261121040000_template_share`)
- [x] Frontend `/i/[slug]` (rendered fresh on every visit, so edits show at once): title "Priya & Arjun are getting married", description from date and venue, `noindex` unless the couple opts in, per-invite OG image in the invitation's colour
- [x] Publish dialog in the editor: suggested link from the names, live availability, search-engine opt-in, then share view (copy, WhatsApp, native share, open, unpublish); the invitation page in the dashboard shows the same share actions once live
- [x] Tests: 8 e2e (availability, link changes and clashes, publish blocked on missing fields, public read without owner data, live edits stay complete, unpublish, ownership) and 1 unit; browser run of publish → guest view → live edit → unpublish (15 checks)
- [ ] _Optional, not built:_ RSVP form + a list of RSVPs in the dashboard (the designs show an RSVP contact instead)

> **Notes:** The guest page isn't cached (it's rendered per request) to keep edits instant. If traffic ever needs it, switch to `'use cache'` with a per-invite tag, invalidated after each save. Found and fixed during testing: changing the link bumped the invitation's version, so the editor's next autosave was refused as "changed in another tab". The dialog now hands the new version back to autosave.

### Phase 7 — Hardening & launch (in progress)
- [x] Error and 404 pages: a site 404 (with header) and a bare one for unmatched URLs, a guest-facing "invitation isn't available" page, error pages with **Try again** and a reference code, and `global-error`
- [x] Structured logging (`AppLogger`: JSON in production, request id on every line, secrets masked), `X-Request-Id` on every response, one access-log line per request (no query strings); Helmet; CORS allows only `FRONTEND_URL`
- [x] Hourly maintenance job (`@nestjs/schedule`): deletes uploads unconfirmed after 1 hour, photos older than 24 hours that none of the owner's invitations reference, expired sessions and spent email links
- [x] Tests: 10 e2e (request ids incl. after body parsing, Helmet and CORS headers, every cleanup rule, session/token cleanup) and 5 unit (logger, `LOG_FORMAT`)
- [x] Backup plan for Postgres: Render point-in-time recovery (paid instance), a logical export before risky migrations, a monthly off-Render copy, one restore rehearsal before launch (backend README → "Backups")
- [x] Deployment setup: `render.yaml` Blueprint (API + Postgres, migrations before each deploy, `/health` check), `vercel.json` (Singapore), step-by-step guide in the backend README → "Deploying"
- [ ] **Your step:** deploy (Render Blueprint, seed, Vercel, Razorpay webhook, R2 domain), check the client IP in the logs, then switch Razorpay to live keys
- [x] Legal pages drafted: Terms, Privacy, Cancellation & Refund, Shipping & Delivery, Contact (all five are on Razorpay's website checklist); linked from the footer, signup and checkout
- [ ] **Your step:** replace the placeholders in the frontend's `src/config/legal.ts`, have the pages reviewed by a lawyer, then set `isPlaceholder: false` (removes the draft notice, allows indexing, adds them to the sitemap)

> **Notes:**
> - **No `loading.tsx` or toasts.** Every dashboard and editor page already streams its data behind a `<Suspense>` fallback, and every action already shows its result or error inline (forms, checkout, autosave status, uploads, publish dialog), so a toast library would add client JS with nothing to call it. Add one when a flow needs feedback away from where the user acted.
> - "Unused" photos are found by searching all of the owner's invitations for any string ending with the photo's storage key, not by walking the schema, so a schema change or a new CDN domain can't make photos that are in use look unused. A row is deleted only after its file is, so a failed R2 delete is retried next hour.
> - The e2e suite uses the development database, so its cleanup tests are scoped to test users (`MediaService.cleanUp({ userId })`).
> - **Render:** the Blueprint uses the smallest paid plans. Free web services can't run `preDeployCommand` and sleep when idle, and free Postgres has no backups. The seed runs from a laptop (it reads the frontend's manifests), with the developer's IP allowed on the database for the duration. `TRUST_PROXY=2` assumes Vercel forwards the visitor's IP on the `/api` rewrite, which isn't documented; the guide has a check. Direct calls to the `onrender.com` address can choose the IP the rate limiter sees.
> - **Legal pages promise:** a full refund within 7 days if the invitation was never published, and for technical failures or duplicate charges; account deletion within 30 days on request. Both are buttons in the admin dashboard since Phase 8.

### Phase 8 — Admin dashboard ✅ (2026-11-23)
- [x] Migration `20261123000000_admin`: `REFUNDED` order status, refund fields on `Order`, `User.deletedAt`, an index for revenue queries
- [x] Refunds: `PaymentGateway.refundPayment` (Razorpay refund API with an idempotency key), `OrdersService.refund` + `completeRefund` (the only way an order becomes REFUNDED; deletes the invitation and photos once; emails the customer), refund webhooks for dashboard refunds
- [x] Account deletion: anonymises the user and deletes invitations, photos, sessions and links; orders are kept for tax records; `/auth/me` treats deleted accounts as signed out
- [x] Catalog editing: name, description, category, tags, price, visibility, order, SEO text. `pnpm db:seed` no longer overwrites these for existing designs (`SEED_RESET_CATALOG=1` does)
- [x] Admin API (`/v1/admin/*`, ADMIN role, no-store): stats, orders, customers, designs
- [x] Frontend `/admin`: overview (stat tiles, 30-day sales chart with a table view, sales by design), orders (status filters, search, pagination, refund with confirmation and the policy hint), customers (search, detail, delete with typed confirmation), designs (edit form through a Server Action that refreshes the catalog cache with `updateTag`); an Admin link in the header for admins; customers see refunded orders
- [x] Tests: 16 e2e (role gating, refund once + concurrent refunds, webhook dashboard/partial/failed refunds, deletion, catalog edits and validation, seed ownership, stats); browser run of every admin page (refund error path, form save and validation, 404 for customers)
- [ ] _Not built:_ thumbnail upload and schema editing (both come from the code: `pnpm thumbnails` + the seed), partial refunds, changing roles (use the seed or the database)

> **Notes:**
> - Found and fixed during testing: the catalog showed prices rounded to whole rupees, so ₹1,234.50 appeared as ₹1,235. `formatPrice` now shows paise whenever a price has them.
> - Edit catalog fields in the admin, not through the API directly: only the admin's Server Action refreshes the site's catalog cache at once. Otherwise changes appear when the cache expires (minutes).
> - A deleted customer's access token stays valid for up to 15 minutes, but `/auth/me` already returns 401, so the site treats them as signed out.

### Phase 9 — HTML templates managed by admins (code done 2026-12-05; browser check and deploy steps open)

**Why:** the owner wants admins to add designs from the dashboard, without a developer. A design is now **one HTML page with Liquid placeholders**, stored in the database, instead of a React component in the frontend. This replaces the React template system completely: the two starter designs are ported to HTML, and `src/templates/` in the frontend goes away. Invitations move to their **own subdomain**: `https://<slug>.<invite host>` (for example `https://raj-weds-khushi.xyz.com`).

**Template format** (full guide: backend `templates/README.md`)
- A complete HTML document (`<head>` and `<body>` required), up to 600 kB, with its CSS inline.
- The fields, sample content and share text sit in the page itself, in `<script type="application/json" id="wc-manifest">{ "schema", "defaultData", "share"?, catalog defaults? }</script>`. It uses the schema format v1, unchanged, and the same validator.
- Placeholders are **Liquid** (LiquidJS, the language of Shopify themes): `{{ brideName }}`, `{% for event in events %}`, `{% if coverPhoto %}`. Every output is HTML-escaped. Extra filters: `format_date`, `date_part`, `format_time`, `tel_href`, `mailto_href`, `safe_url`, `initials`, `or` (placeholder text for blank fields in drafts), `asset_url`.
- Images, fonts, music and scripts the design needs are uploaded as **template assets** and referenced with `{{ 'flower.png' | asset_url }}`. Google Fonts are allowed; nothing else external loads (CSP).
- JavaScript is allowed (countdowns, animations). Scripts read the content from `<script type="application/json" id="wc-data">`, which the platform adds. Placeholders inside `<script>` or `on*=` attributes are rejected, and so are `include`, `render`, `layout` and `block`. `raw` still escapes.

**Security model**
- Admins (trusted) write the HTML; customers (untrusted) only supply data, which is always escaped and validated against the schema.
- Every rendered page is served with a CSP that **sandboxes** it (`sandbox allow-scripts allow-popups …`, opaque origin) and allows only inline scripts and styles, the asset CDN, Google Fonts and Google Maps/YouTube frames. `connect-src 'none'`, so a design can't call any API or track guests. Sandboxed pages can't read or set cookies, so a design can't touch the main site's session even though invitations share its parent domain.
- The editor and admin previews use `<iframe sandbox="allow-scripts …" srcdoc>`; the catalog preview loads the API page (sandboxed by its CSP header) in an iframe.
- The API rejects state-changing requests whose `Origin` isn't `FRONTEND_URL` (same-site CSRF defence, now that subdomains exist).

**Backend**
- [x] `Template`: drop `componentKey`, add `html`; new `TemplateAsset` (`templateId`, `name`, `key`, `mimeType`, `sizeBytes`)
- [x] `template-html.ts` (`analyzeTemplate`, `renderPage`) and `TemplatePagesService`: parse (manifest block, Liquid, static checks, unknown variables and asset names), validate (schema, sample data publishable, share placeholders, test renders with sample and with empty data) and render (`sample`, `preview`, `live` modes; head injection: CSP meta, title/description/OG/robots in live mode, `wc-data`; a small "made with" footer in live mode)
- [x] Rendered pages: `GET /templates/:slug/page` (sample), `GET /public/invitations/:slug/page` (live), `POST /invitations/:id/preview { data }` (editor, draft data)
- [x] Admin: `POST /admin/templates/check { html }` (problems + detected fields, no save), `POST /admin/templates/preview { html, data? }`, `POST /admin/templates` (create, hidden until made visible), `PUT /admin/templates/:id/html` (replace; refused if existing invitations would no longer validate), `DELETE /admin/templates/:id` (only without orders), assets: `PUT /admin/templates/:id/assets/:name` (raw body), `DELETE …/assets/:name`, thumbnail = asset named `thumbnail.*`
- [x] Starter designs live in the backend repo: `templates/<slug>/template.html` + `templates/<slug>/assets/`. `pnpm db:seed` syncs them (code-owned: html, schema, sample data, share, assets; catalog fields only on create). `pnpm templates:check` validates them. `TEMPLATES_DIR` now defaults to `./templates`.
- [x] Reserved invitation links (`www`, `api`, `admin`, …), since links are now subdomains
- [x] `INVITE_HOST` env (default: `FRONTEND_URL`'s host without `www.`)
- [x] Tests: escaping (no HTML injection from data), static checks, CSP headers, admin create/replace/assets/delete, previews, Origin check

**Frontend**
- [x] `proxy.ts`: requests to `<slug>.<NEXT_PUBLIC_INVITE_HOST>` are rewritten to `/invite-page/<slug>` (a route handler that streams the API's live page with its headers); every other path on an invitation host is a 404. `/i/<slug>` on the main site redirects to the subdomain.
- [x] Editor preview: sandboxed `srcdoc` iframe fed by `POST /invitations/:id/preview` (debounced, double-buffered so it doesn't flash, scroll position kept)
- [x] Catalog preview and design page use the rendered sample page; thumbnails come from the API (`thumbnail.*` asset)
- [x] Admin: `/admin/templates/new` (paste or choose an HTML file, check, preview, create), and on each design: replace HTML, assets, catalog picture, delete
- [x] Remove `src/templates/` (React designs, registry, renderers), `/dev/templates`, the editor frame page; move the schema types to `@/lib/template-schema`
- [x] Invite links everywhere use `inviteUrl(slug)` (subdomain)
- [x] Privacy Policy: invitation pages may load fonts from Google Fonts

> **Notes:** the starter designs (Royal Marigold, Sage & Linen) were ported to Liquid HTML with their ornaments as inline SVG symbols, and their thumbnails moved to `templates/<slug>/assets/thumbnail.webp`. Rendered pages get their sandbox from a CSP header (live and sample pages) or the iframe's `sandbox` attribute plus a `<meta>` CSP (`srcdoc` previews). Template asset files are served with `Cross-Origin-Resource-Policy: cross-origin` and `Access-Control-Allow-Origin: *`, because sandboxed pages have an opaque origin (in production, the R2 bucket's CORS must allow GET from any origin, for fonts). `pnpm thumbnails` now screenshots the API's sample pages into `thumbnails/` for upload. Tests: 124 unit, 109 e2e (16 new in `test/html-templates.e2e-spec.ts`). **Later (2026-12-07):** a third starter design, *Saffron Ghat* (Indian, ₹1,999), written straight as HTML: a temple-doors opening screen, soft tanpura-and-bells music synthesised with Web Audio (no audio file), swipeable event cards, an embedded Google map of the venue, meet the couple, RSVP link, things to know, and Instagram/live-stream links. All artwork is original inline SVG. Then a fourth, *Starlit Mandir* (Indian, ₹2,499): the owner asked for the look, components and animations of their reference invitation, so it follows the same sequence of scenes, palette, free Google Fonts and kinds of motion, with all-new SVG artwork and text — an aurora sky over a hilltop temple with parallax, a purple damask invitation with a kalash medallion, gold oval frames with bows for events (photo or coloured motif), a paper map card, an envelope that opens, a pink "meet the couple" room with a golden shrine, a photo strip, a scalloped RSVP seal, illustrated notes, a jharokha whose shutters open, a countdown in a dotted night forest, and a synthesised music-box tune that starts on the first tap.

**Deploying:** the invite host needs a wildcard DNS record and a wildcard domain on Vercel (`*.xyz.com`, which needs Vercel's nameservers). Locally, `http://<slug>.localhost:3000` works without any setup in Chrome, Edge and Firefox.

### Phase 10 — Account area, navigation and user management ✅ (planned 2026-12-10, done 2026-12-11)

**Why:** the owner tested the site on 2026-12-10 and found:
1. **A bug:** after one user signed out and another signed in, the new user's dashboard showed the sign-out button stuck on "Signing out…".
2. **No account area:** customers can't edit their profile or password, and can't see receipts or billing history. `/dashboard/account` has been in §7 since the start but was never built.
3. **The header doesn't show where you are:** "Templates" isn't highlighted on the catalog pages.
4. **The admin can't manage people or links:** there's no active/suspended status for customers, no list of every invitation link, and no way to disable a link or a user.

**Cause of the "Signing out…" bug:** `SignOutButton` sets `pending = true` and never resets it. It relied on the page unmounting. With Cache Components, Next 16 doesn't unmount pages you navigate away from: it hides them with React `<Activity>` and keeps their `useState` (Next docs: `02-guides/migrating-to-cache-components.md`, "Component state now persists across navigations"). So the old `/dashboard` came back, still pending, for the next user. Other client components carry the same risk, and so does any client state from the previous user. **Rule from now on:** changing *who* is signed in (sign in, sign up, Google callback, sign out, account deletion, suspension) does a full page load (`window.location.replace(...)`), so nothing of the previous user survives in memory. Plain navigation keeps using the router. When 10a is done, update the "Auth in code" section of CLAUDE.md (it still says `router.replace` + `router.refresh`).

Each step below ends with something that can be demoed, and is committed on its own branch (`phase-10a-…`, …) as before. The order matters: bugs first; the audit log before the admin actions that write to it.

#### 10a — Bug fixes and navigation ✅ (2026-12-10)
- [x] Sign-out: after `POST /auth/logout`, a full page load to `/` instead of `router.replace` + `router.refresh`; the same after a successful sign-in and sign-up (to the safe `next` path). Google sign-in already was a full load. All through `reloadAs()` (`@/lib/auth/reload-as`)
- [x] Every button with a pending flag resets it in `finally` (or once the action is done, if the component stays mounted): `delete-account-button`, `delete-template-button`, `refund-button`, `replace-html-panel`, `template-workbench`, `new-template-form`, `publish-dialog`. Add a short rule to CLAUDE.md: never rely on unmounting to reset state. _Five already did; `delete-template-button` now resets in `finally`, and `new-template-form` is remounted empty after a create (it kept the pasted HTML too)._
- [x] **Header navigation with the current section highlighted:**
  - a client `MainNav` built like `AdminNav` (`usePathname`, `aria-current="page"`, inside `<Suspense>` with a fallback that has no highlight, so the header stays in the static shell);
  - Templates is active on `/templates/**`, Dashboard on `/dashboard/**`, Admin on `/admin/**`.
- [x] **Account menu** in the header for signed-in users:
  - an initials button opens a dropdown (shadcn `dropdown-menu`, i.e. Base UI Menu) with the user's name and email, My invitations, Orders & receipts, Profile & security, Admin (admins only), and Sign out;
  - Sign out leaves the dashboard page and lives here;
  - visitors keep the plain "Sign in" button.
  - _Built with My invitations, Orders, Admin and Sign out; the Profile & security entry is added in 10b with its pages._
- [x] Mobile header: everything fits at 360 px wide (the menu takes the account links; Templates stays visible)
- [x] **Frontend tests start here:**
  - set up Playwright, running against the local site and API;
  - first tests: sign in as A, sign out, sign in as B; the dashboard shows B and no "Signing out…";
  - the header highlights the right link on `/templates`, `/dashboard` and `/admin`.

> **Notes (10a):**
> - The bug was reproduced first against the original code (a one-off Playwright script of the owner's steps: the second user's dashboard showed "Signing out…"), then fixed.
> - **Playwright:** `pnpm test:e2e` in the frontend; 8 tests, desktop and a 360 px phone.
>   - It starts both dev servers if none are running, and uses the installed Chrome (no browser download).
>   - Test accounts are `@e2e.test`: `global-setup` signs them up through the API and saves their cookies; `global-teardown` runs the backend's new `pnpm e2e-users cleanup`. One is promoted to admin with `pnpm e2e-users promote`.
>   - The API allows 10 sign-ins a minute per IP, so wait a minute between runs.
> - **Fastest and most reliable run:** `pnpm build && pnpm start`, then `pnpm test:e2e` (31 s). On the dev server, each page compiles on its first visit, which can take over a minute on this drive.

#### 10b — Customer account area ✅ (2026-12-10)
The dashboard gets its own tab bar (`DashboardNav`, built like `AdminNav`): **Invitations · Orders & receipts · Profile · Security**.

**Backend** (new `UsersController` at `/users/me`; every route is 🔒 and only ever touches the caller's own account)
- [x] `PATCH /users/me` `{ name?, phone? }`. The phone number is optional (Indian mobile format), shown on receipts and used to pre-fill Razorpay checkout. Migration: `User.phone`
- [x] **Changing email:** `POST /users/me/email` `{ newEmail, password? }`:
  - the password is required when the account has one;
  - sends a confirmation link to the **new** address (new token type `EMAIL_CHANGE`, which stores the new address);
  - the email changes only when the link is clicked, and the old address gets a notice;
  - 409 `EMAIL_TAKEN`; throttled.
- [x] **Changing the password:** `POST /users/me/password` `{ currentPassword?, newPassword }`:
  - Google-only accounts can set a first password without a current one;
  - signs out every other device;
  - sends a "your password was changed" email;
  - throttled.
- [x] **Signed-in devices:**
  - `GET /users/me/sessions`: device (parsed from the user agent), approximate place (IP shown masked), last used, and which session is this one;
  - `DELETE /users/me/sessions/:id` signs out one device;
  - `POST /users/me/sessions/revoke-others` signs out all other devices.
- [x] **Self-service account deletion:** `DELETE /users/me` `{ confirmEmail, password? }`:
  - move the deletion logic from `AdminAccountsService` into a shared `AccountsService`, used by both the admin and the customer;
  - same effect as the admin deletion: anonymise the account, delete invitations, photos and sessions, keep orders;
  - refused for admins.
- [x] **Receipts:**
  - migration: `Order.receiptNumber`, sequential per financial year (e.g. `WC-2026-27-000123`), given out inside `OrdersService.fulfil`'s transaction, so numbers have no gaps;
  - also store `Order.paymentMethod` (e.g. "UPI", "Netbanking · HDFC", "Card · Visa •••• 1111"), taken from Razorpay's payment details when the order is paid;
  - back-fill both for existing paid orders;
  - `GET /orders/:id` returns everything a receipt needs: the business details come from the frontend's legal config, the customer's details from the order.
- [x] The "payment received" email links to the receipt

**Frontend**
- [x] `/dashboard/account` (**Profile**):
  - name, phone, and email (with the "confirm your new address" flow);
  - the email-verification banner moves here, plus a small reminder on the dashboard.
- [x] `/dashboard/account/security`:
  - change or set a password;
  - signed-in devices, with "Sign out" per device and "Sign out everywhere else";
  - **Delete my account**, behind a typed confirmation that lists what will be deleted.
- [x] `/dashboard/orders` (**Orders & receipts**):
  - every paid and refunded order with date, design, amount, payment method, status (Paid / Refunded on <date>), a link to the invitation and "View receipt";
  - totals paid and refunded;
  - abandoned checkouts are hidden.
- [x] `/dashboard/orders/[id]`: a printable **receipt page**:
  - business details from `@/config/legal`, customer, design, amount, payment ID, receipt number, refund line if refunded;
  - "Download PDF" opens the browser's print dialog (print stylesheet, no PDF library);
  - it says **"Receipt", not "Tax invoice"**, until the business has a GSTIN in `@/config/legal` (see the decisions below).
- [x] Add `/dashboard/account*` and `/dashboard/orders/*` to `proxy.ts`'s protected paths (already covered by `/dashboard`; check)
- [x] **Privacy Policy:** add the phone number to the data we collect, and the devices list (user agent and IP were already stored)
- [x] **Tests:**
  - e2e for every `/users/me` route: owner-only, throttling, email change via the token, password change signs out other sessions, self-deletion;
  - receipt numbers are sequential and unique when two payments arrive at once;
  - Playwright: edit the profile, change the password, open a receipt.

> **Notes (10b):**
> - **Where the code went:** the `/users/me` routes are `AccountController` + `AccountService` in the auth module (they share the password, token and session code), not a new `UsersController`. The shared deletion logic is `AccountDeletionService` in the users module; `AdminAccountsService` now calls it.
> - **Confirming a new email:** `POST /users/me/email/confirm` `{ token }` is public (the token identifies the account), so the link works on any device. Page: `/confirm-email`. If someone else took the address in the meantime it answers 409 `EMAIL_TAKEN`.
> - **Receipt numbers:** `ReceiptCounter` (one row per financial year) is incremented inside `fulfil`'s transaction. The migration numbered the two paid orders already in the development database. The backend e2e tests use the development database, so each run uses up real development numbers; locally the sequence has gaps, production won't.
> - **Payment method:** fetched from Razorpay (`GET /payments/:id?expand[]=card`) after the payment, best effort: if Razorpay doesn't answer, the receipt says "Razorpay".
> - **Dashboard tabs:** the tab pages moved into the route group `app/(site)/dashboard/(tabs)/` (URLs unchanged). `AdminNav` and `DashboardNav` share `TabNavLinks` (`components/layout/tab-nav.tsx`).
> - **Dates** on receipts and order lists are shown in IST whatever the server's time zone (`formatDate` / `formatDateTime` in `@/lib/format`), so a receipt's date matches its financial year.
> - **Privacy Policy:** besides the phone number and the devices list, it no longer says we "never receive" card details. Receipts store the card network and last four digits (or the bank's name), so it now says we never *store* full card numbers, UPI IDs or bank account details.
> - **Playwright** (13 tests): a fourth test account (`account`) is used by `e2e/account.spec.ts`, because it changes its password. The receipt test gets a paid order from `pnpm e2e-users paid-order <email>` (a fixture with a `WC-TEST-…` number that skips Razorpay and the real counter). Account deletion is only tested up to the confirmation dialog in the browser, and end to end in the backend.

#### 10c — Admin: activity log and customer management ✅ (2026-12-11)
**Activity log first,** so every new admin action is recorded from the start.
- [x] **The log itself:**
  - migration: `AdminAction` (`adminId`, `action`, `targetType`, `targetId`, `details` JSON, `createdAt`; indexes on target and time);
  - an `AdminAuditService.record(...)`, called in the same transaction as each change;
  - recorded actions: refunds, account deletion, design create, replace, edit and delete, and asset upload/delete;
  - and every action added in 10c and 10d.
- [x] `GET /admin/activity?admin=&targetType=&targetId=&page=` and an **Activity** tab in the admin

**Account status**
- [x] Migration: `User.suspendedAt`, `suspendedReason`, `suspendedById`, and `User.lastSeenAt` (set at sign-in and on token refresh, at most once an hour)
- [x] **A suspended user can't sign in:**
  - login and refresh answer 403 `ACCOUNT_SUSPENDED`, with a message to contact support; the Google callback redirects to `/login?error=account_suspended`;
  - suspending deletes all their sessions;
  - `/auth/me` treats them as signed out.
- [x] **No 15-minute window after suspension or deletion:**
  - `JwtAuthGuard` checks that the token's session still exists and the user isn't suspended or deleted;
  - it's one indexed lookup, cached for 30 s per API instance;
  - this also closes the same gap that account deletion has today (§9 Phase 8 notes).
- [x] **Admin endpoints:**
  - `POST /admin/users/:id/suspend` `{ reason }` (taking links offline moved to 10d, see the notes);
  - `POST /admin/users/:id/reactivate`;
  - `POST /admin/users/:id/sign-out-everywhere`;
  - `POST /admin/users/:id/password-reset`: emails the customer a reset link; the admin never sees or sets a password;
  - `POST /admin/users/:id/resend-verification`;
  - `PATCH /admin/users/:id/role` `{ role }`. 400 `CANNOT_CHANGE_OWN_ROLE`, 409 `LAST_ADMIN` (there must always be one admin);
  - suspend refuses other admins (409 `CANNOT_SUSPEND_ADMIN`): demote first. Every action refuses your own account (400 `CANNOT_TARGET_SELF`) and deleted ones (409 `USER_DELETED`).
- [x] **Customer list** (`GET /admin/users`): add `status` = `all` | `active` | `suspended` | `unverified` | `deleted` | `admins`, and `sort` = `joined` | `lastSeen` | `spent`. Each row gets status, last seen, amount spent, and invitations (live / total)
- [x] `GET /admin/users/export.csv` (same filters, streamed; email, name, phone, status, joined, last seen, orders, spent)
- [x] **Frontend `/admin/users`:**
  - filter tabs: All · Active · Suspended · Unverified · Deleted · Admins, with counts;
  - sort, search (exists), status badges, last seen, spent, live links, and an "Export CSV" button.
- [x] **Frontend `/admin/users/[id]`:**
  - profile and status, signed-in devices, orders, and their invitation links with live state (disabled state and enable/disable from 10d);
  - the customer's activity-log entries;
  - an **actions** panel: Suspend / Reactivate (dialog with a required reason; the "take their links offline too" checkbox comes in 10d), Sign out everywhere, Send password-reset email, Resend verification, Make admin / Remove admin, Delete (exists).
  - Every destructive action has a confirmation dialog that states the consequences.
- [x] **Emails to the customer:** account suspended (with the reason and a support contact) and reactivated
- [x] Overview tiles: active customers (seen in the last 30 days), new this month, suspended
- [x] **Terms:** say we may suspend accounts and take invitations offline for misuse (Terms already mentions acceptable use; check the wording)
- [x] **Tests (e2e):**
  - role gating;
  - a suspended user can't sign in or refresh, and their existing access token stops working within the cache window;
  - the own-account guards (the last-admin guard can't be reached through the API, see the notes);
  - the CSV needs admin and escapes formula characters (`=`, `+`, `-`, `@`);
  - every action writes one `AdminAction`.
  - _Moved to 10d:_ reactivation restores only the links the suspension took down.

> **Notes (10c):**
> - **Taking links offline moved to 10d.** It needs `Invitation.disabledAt`, which is 10d's migration. 10d adds `takeLinksOffline` to the suspend body, the checkbox to the dialog, and "reactivate restores only the links the suspension took down" (with its test). Until then a suspended customer's published invitations stay online, as the Phase 10 decisions say.
> - **The guard now reads the role from the database** (`SessionCheckService`, `src/modules/auth/session-check.service.ts`): `req.user.role` comes from the live lookup, not the token, so promoting or demoting someone applies within 30 s without signing in again. `forgetUser(id)` / `forgetSession(id)` drop the cache entry at once on this instance; `SessionsService`, `AccountService` and `AdminAccountsService` call them.
> - **`LAST_ADMIN` can't be reached through the API:** the caller is always another active admin, and you can't change your own role. The check stays as a safety net (for example against two admins demoting each other at once), without a test.
> - **Suspension and sign-in:** the suspension check is in `startSession`, after the password check, so only someone who knows the password learns that the account is suspended; a wrong password still answers `INVALID_CREDENTIALS`. "Forgot password" silently skips suspended accounts, and the admin's "Send password reset" refuses them (409 `ACCOUNT_SUSPENDED`).
> - **Deleting an account clears its suspension** (fields and the reason in the activity log), so the log keeps who did what and when, against an id that no longer names anyone (Privacy Policy §5).
> - **CSV:** `src/common/csv.ts` (formula characters prefixed with `'`, RFC 4180 quoting, CRLF), a BOM so Excel reads UTF-8, times in IST, file `customers-<date>.csv`. The export itself is logged (`user.export_csv`). The button downloads through `apiDownload()` (`@/lib/api/client`), which refreshes an expired session like `apiFetch`.
> - **Privacy Policy:** now lists the last-seen date and records of staff actions on an account (with how long they're kept). **Terms §9** says what suspension means (sign-in blocked, nothing deleted, reason emailed) and that customers can delete their account themselves.
> - **Tests:** backend 145 unit and 143 e2e (`test/admin-users.e2e-spec.ts`, 15 tests). Playwright 16: `e2e/admin-users.spec.ts` suspends and reactivates a fifth test account (`suspendee`) through the admin UI, checks the customer is signed out and refused, the filters and the activity log. Tests that delete an account must remove the anonymised row by id afterwards: its email is no longer `@e2e.test`, so the cleanup can't find it.

#### 10d — Admin: invitation links ✅ (2026-12-11)
- [x] **Moved from 10c:** `POST /admin/users/:id/suspend` takes `{ reason, takeLinksOffline }` (disables their live links with reason `ACCOUNT_SUSPENDED`), the suspend dialog gets a "take their links offline too" checkbox, and reactivating re-enables only the links that the suspension disabled (e2e test included). Update Terms §9 ("nothing in it is deleted" stays true; say links may be taken offline)
- [x] Migration: `Invitation.disabledAt`, `disabledReason` (`ADMIN` | `ACCOUNT_SUSPENDED`), `disabledNote` (shown to the owner), `disabledById`
- [x] **A disabled link:**
  - the public page answers **410** with a guest-facing "This invitation isn't available" page (`noindex`), not the 404 page;
  - the share picture (`/invite-og/<slug>`) is a 404;
  - the owner can still edit their content, but can't publish or change the link until it's re-enabled (409 `INVITATION_DISABLED`);
  - the dashboard card and the editor show a "Taken offline by the site team" banner with the note.
- [x] `GET /admin/invitations?status=&q=&template=&page=`:
  - `status` = `all` | `live` (published and not disabled) | `draft` | `disabled`;
  - `q` matches link, title and owner email/name.
- [x] `GET /admin/invitations/:id`
- [x] `POST /admin/invitations/:id/disable` `{ note }` and `POST /admin/invitations/:id/enable`. Both write an `AdminAction` and email the owner
- [x] **Frontend `/admin/invitations`** (new **Links** tab):
  - filters All · Live · Draft · Offline, with counts;
  - search, filter by design;
  - columns: link (opens the subdomain in a new tab), title, design, owner (links to the customer), status, published, last edited;
  - row actions: Open, Copy link, Take offline (dialog with a required note), Put back online.
- [x] **Frontend `/admin/invitations/[id]`:** details, a preview of the live page (sandboxed, as everywhere), the order it came from, and its log entries
- [x] Overview tiles: live links, drafts, disabled
- [x] **Tests:**
  - e2e: a disabled page answers 410, publish and slug changes are refused while disabled, re-enabling restores the page, filters and search, role gating;
  - Playwright: disable a link from the admin and see the guest page.

> **Notes (10d):**
> - **The UI says "offline", the API says "disabled".** Admins "Take offline" and "Put back online"; owners and guests never see the word "disabled".
> - **`AdminInvitationsService`** (`src/modules/admin/admin-invitations.service.ts`) holds the list, detail, preview, disable and enable. The list search takes a pasted invitation URL too (`slugFromSearch()` strips the scheme and keeps the first label of the host).
> - **Who can put a link back online:** reactivating an account restores only links with reason `ACCOUNT_SUSPENDED`. If an admin takes offline a link that's already offline because of a suspension, the reason becomes `ADMIN`, so reactivating the account leaves it offline. Taking an `ADMIN`-offline link offline again is 409 `ALREADY_DISABLED`; putting an online link back online does nothing (204, no log entry). Drafts can be taken offline too, which stops them being published.
> - **Guests:** the page and the JSON answer 410 `INVITATION_DISABLED`; the frontend's invitation route shows "This invitation isn't available" (410, `noindex`); `/invite-og/<slug>` is a 404. The admin preview still renders the saved content.
> - **Emails:** taking a link offline (with the note and a dashboard link) and putting it back online (with the link if it's live, or "you can publish it again"). The suspension and reactivation emails say how many links went offline or came back. No email when the owner's account is deleted.
> - **Counts:** "live" everywhere (overview tiles, customer list, customer detail) now means published **and** not offline. `GET /admin/stats` → `invitations: { total, live, drafts, disabled }` (it used to have `published`).
> - **Privacy:** deleting an account clears the `details` of its `user.suspend` entries and of every log entry about its invitations (the notes), like the suspension reason in 10c. The Privacy Policy now mentions staff actions on invitations and that these reasons are deleted with the account; Terms §9 says links can be taken offline (nothing deleted, the owner is told why and can still edit).
> - **Fixture:** `pnpm e2e-users published-invitation <email>` (backend) creates a paid order and a published invitation (`e2e-<hex>`, "E2E test invitation") and prints `<id> <slug>`; `e2e/admin-links.spec.ts` uses it.
> - **Phone layout:** the admin has six tabs, so on phones Overview reads "Home" (with "Users" and "Log") to fit at 360 px.
> - **Tests:** backend 145 unit and 151 e2e (`test/admin-invitations.e2e-spec.ts`, 9 tests; the receipt check in `orders.e2e-spec.ts` now waits for the email instead of a fixed 300 ms, which was flaky on a busy machine). Playwright 18 (`e2e/admin-links.spec.ts`: take a link offline from the list, guest 410, the owner's notice, the log; then put it back online).

#### 10e — Show-password button ✅ (2026-12-11)
Asked by the owner after 10d: every password field gets an eye icon that shows what was typed.
- [x] `PasswordInput` (`src/components/auth/password-input.tsx`): the eye button inside the field (crossed out while the password is shown), `aria-pressed`, hidden again when the form is submitted, Edge's own reveal button turned off
- [x] Used for all nine password fields: sign in, sign up, reset password (2), change password (3), change email, delete account
- [x] Playwright: `e2e/password-input.spec.ts` on desktop and phone (20 tests in total)

#### Decisions taken for Phase 10 (the owner can change them before the step is built)
- **Suspending someone doesn't take their invitation offline by default.** Their guests are probably not the problem. The suspend dialog has a "take their links offline too" checkbox, and links can also be disabled one by one.
- **Receipts, not GST tax invoices,** until the business registers for GST. A tax invoice needs a GSTIN, HSN/SAC code and tax breakdown. When there is one, add it to `@/config/legal` and the receipt becomes a tax invoice.
- **Self-service deletion is immediate.** The Privacy Policy promises "within 30 days of a request", so this is stricter than promised.
- **Phone number is optional** and only used on receipts and to pre-fill checkout.
- **No guest analytics (page views) in this phase.** Counting views would change the Privacy Policy and the "no tracking" promise of the sandbox. It's a separate decision for later.

### Phase 11 — The admin app moves to its own repo ✅ (2026-12-11)
Asked by the owner: move the admin out of the website into `Trackbud-admin`, deployable on Cloudflare Workers and Pages, with no server rendering (Vite + React).
- [x] `Trackbud-admin`: Vite 8 + React 19 + TypeScript, React Router 7 (lazy page chunks), TanStack Query, Tailwind 4 and the same shadcn `base-nova` components and theme as the website
- [x] Every admin page ported with the same features: overview, orders and refunds, customers, designs (including add a design, replace the page, files), invitation links, activity. Paths lose the `/admin` prefix
- [x] Its own sign-in page (`/login?next=`); signed-out visitors are sent there, non-admins get an explanation
- [x] Cloudflare: `wrangler.jsonc` (Static Assets from `dist/`, SPA fallback) and `worker/index.ts`, which proxies `/api/*` to `API_URL` so the auth cookies stay first-party; security headers in `public/_headers` (no CSP, because design previews inherit it)
- [x] API: `ADMIN_URL` joins `FRONTEND_URL` in CORS and the Origin check
- [x] API: `CatalogCacheService` tells the website to expire its catalog cache after design changes (replaces the website's `refreshCatalog` Server Action); the website's `/internal/catalog-revalidate` checks `CATALOG_REVALIDATE_SECRET`
- [x] Website: admin pages, components and tests removed; the header's Admin link goes to `NEXT_PUBLIC_ADMIN_URL`; `/admin/...` redirects there
- [x] Tests: the admin Playwright tests moved to `Trackbud-admin/e2e` (sign-in, suspend/reactivate, links, a catalog edit seen on the website, the layout on desktop and phone); the website keeps a header test for the Admin link and the redirect

> **Notes (Phase 11):**
> - Sign-in is per site: the admin signs in on the admin app. Locally the two share cookies (both on `localhost`), in production they don't (different hosts), which is intended.
> - Password resets and email confirmation still happen on the website; the admin app's sign-in page links there.
> - The deploy steps are in `Trackbud-admin/README.md`: `pnpm deploy` (or Workers Builds from GitHub), then set `API_URL` and the `VITE_*` build variables, and add the admin URL to the API's `ADMIN_URL` and the website's `NEXT_PUBLIC_ADMIN_URL`.

### Phase 11b — The admin's own account ✅ (2026-12-11)
Asked by the owner: "in the admin panel there is no functionality where admin can update the email and password". The owner chose the admin's **own** account (not customers': those keep the reset email, and the admin never sees or sets a customer's password).
- [x] Admin app: **My account** page (`/account`), opened from the admin's name in the header (an icon on phones)
- [x] Email: new address + current password → the API's `POST /users/me/email` sends a confirmation link to the new address (it opens on the website's `/confirm-email`); nothing changes until it's opened
- [x] Password: current + new + confirm → `POST /users/me/password`; other devices are signed out and a notice is emailed. Accounts made with Google get "Set a password" (no current password)
- [x] Errors land on their field (wrong password, same email, address taken, too short); checked in the browser before anything is sent
- [x] No API or website changes: both endpoints already existed (Phase 10b)
- [x] Playwright: a second test admin (`selfAdmin`) asks to change its email, then changes its password and signs in with the new one (14 admin tests)

### Phase 12 — Discounts set by the admin ✅ (code done 2026-12-15, on branch `phase-12-discounts`)
Asked by the owner: "implement the discount functionality on the template which is decided by admin". The owner skipped the options question, so the recommended defaults were used: **a percentage off (1–90%), optional start and end dates, applied automatically to everyone (no coupon codes)**. The owner can change any of these.
- [x] API: `Template.discountPercent` / `discountStartsAt` / `discountEndsAt` (DB check: 1–90); `Order.listPriceInPaise` / `discountPercent` record the offer on each order
- [x] API: one rule, `effectivePrice()` in `src/modules/templates/pricing.ts`, used by both the public catalog and `createCheckout`, so the shown price and the charge can't disagree. Rounded to the nearest paisa; never under ₹1
- [x] API: `PATCH /admin/templates/:id` takes the discount (cross-field checks, activity-log details); price sorts use the current price
- [x] API: a once-a-minute job (`discount-windows`) expires the website's catalog cache when a scheduled offer starts or ends
- [x] Website: `PriceTag` shows the sale price, the usual price struck through and "% off" on the cards, the design page (with "Offer ends …"), the preview bar and the social image; JSON-LD `price` is the sale price with `priceValidUntil`
- [x] Website: checkout lists the usual price and the offer; if the price changed since the page loaded (an offer started or ended), the Pay button stops, shows the new amount, and the next click pays it. Receipts show the offer line
- [x] Website: Terms (§3: you pay the price shown at checkout; offers that start or end later change nothing) and Refund Policy (we refund what you paid) updated, `lastUpdated` 2026-12-15
- [x] Admin app: a Discount section on the design page (percent, start and end in India time, a live "customers pay ₹X" preview, the current state, Clear discount); the designs list shows sale and scheduled offers; the order page and the activity log show the discount
- [x] Tests: API unit tests for the rounding and the window edges, e2e tests for the catalog and checkout amounts, scheduled offers, validation and the job; an admin Playwright test sets 20% off, sees it on the website, then clears it

> **Notes (Phase 12):**
> - The website's catalog is cached for minutes, so for up to a minute after an offer starts or ends the page can show the old price. Checkout always charges by the server's clock, and the checkout guard makes the customer confirm the new amount first.
> - The admin form sends discount fields only when they changed, because the API refuses an end date in the past (so an offer that already ended doesn't block saving the name).

---

## 10. Testing strategy

- **Backend (done):** unit tests (153 after Phase 12) for auth, signatures, `schemaToZod`, the template engine (escaping, static checks, CSP), logging and more; e2e tests (156 after Phase 12, Vitest + Supertest against the local database) for auth, templates, orders and webhooks, the editor and uploads, publishing, hardening, the admin API, and HTML designs (admin flow, rendered pages and their CSP, previews, reserved links, the Origin check), the account area, admin customer management, invitation links and discounts.
- **Frontend:** Playwright (`e2e/`, 17 tests after Phase 11) covers sign-in and account switching, the header (including the Admin link and the old `/admin` redirect), the account area and receipts, and the show-password button.
- **Admin app:** Playwright (`Trackbud-admin/e2e/`, 15 tests) covers sign-in (admins, non-admins, wrong password, `next`), the admin's own email and password (My account), suspend/reactivate, taking a link offline and back online, a catalog edit and a discount showing on the website, and the layout on desktop and a phone. Still to do: component tests for the form generator, and the main path: browse → buy → (Razorpay stubbed or test mode) → edit → publish.
- Use Razorpay **test mode** keys everywhere until launch.

## 11. Risks & notes

- **Template quality drives sales.** Budget real design time for each template, and keep them all original.
- **Schema changes after launch:** if a template's schema changes, existing invitations still hold old data. Keep `schema.version` and write small migration functions, or only make additive changes.
- **Image-heavy invites:** compress every image on the client, serve from the CDN, and lazy-load galleries.
- **Razorpay account activation** needs live website and legal pages. Start that process early in Phase 7.

---

## 12. What's next

Phases 0–12 are built (Phase 10: bug fixes and navigation, the customer account area, admin customer management and invitation links; Phase 11: the admin app on its own; Phase 12: admin-set discounts). The remaining work, in order (details in HANDOFF.md §5–§8):

**Owner's steps**
- [x] Approve merging the phase branches into `main` (done 2026-12-11 for Phases 9–10)
- [x] Approve merging `phase-11-admin-app` into `main` (done 2026-12-11, all three repos)
- [ ] Approve pushing and merging `phase-12-discounts` (all three repos)
- [ ] Deploy the admin app to Cloudflare (`Trackbud-admin/README.md`) and set `ADMIN_URL`, `NEXT_PUBLIC_ADMIN_URL` and `CATALOG_REVALIDATE_SECRET`
- [ ] Razorpay: ~~test keys → one test payment~~ (done 2026-12-07) → fix refunds on the Razorpay account → webhook (including refund events) → live keys after activation
- [ ] Cloudflare R2 bucket, token, custom domain and CORS; SMTP provider
- [ ] Deploy (backend README → "Deploying") and check the client IP in the Render logs
- [ ] Real business details in `src/config/legal.ts`, a lawyer's review, then `isPlaceholder: false`
- [ ] Look at the four starter designs on a real phone (Saffron Ghat and Starlit Mandir: also listen to the music)

**Engineering**
- [x] **Phase 10a** (2026-12-10): fix the "Signing out…" bug and the other stale pending states; header with the current section highlighted; account menu; Playwright set up with the first regression tests
- [x] **Phase 10b** (2026-12-10): customer account area: profile, email and password change, signed-in devices, self-service deletion, orders and printable receipts
- [x] **Phase 10c** (2026-12-11): admin activity log, then customer management: active/suspended/unverified/deleted filters, suspend and reactivate, sign out everywhere, password-reset email, role changes, CSV export
- [x] **Phase 10d** (2026-12-11): admin invitation links: every link with live/draft/offline filters, take offline and put back online (guest page answers 410), owner notified; suspension can take a customer's links offline too
- [x] **Phase 10e** (2026-12-11): an eye button on every password field to show what was typed
- [x] **Phase 11** (2026-12-11): the admin moved to its own Vite + React app (`Trackbud-admin`) for Cloudflare Workers
- [x] **Phase 11b** (2026-12-11): My account in the admin app (the admin's own email and password)
- [x] **Phase 12** (2026-12-15, branch `phase-12-discounts`): discounts set by the admin per design (percentage, optional dates, automatic)
- [ ] Fix the dev-only instant-navigation/prerender warnings on `/`, `/templates/[slug]`, `/templates/category/[category]` and `/templates/royal-marigold/preview` (HANDOFF.md §6)
- [ ] Frontend tests: Playwright smoke test of the main path (browse → buy → edit → publish); component tests for the form generator
- [ ] Optional, if wanted: RSVP form and list, more designs, partial refunds, guest page-view counts (needs a Privacy Policy change)

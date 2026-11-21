# Online Wedding Invitations — Project Plan

_Last updated: 2026-11-21_

> This file is copied in both repos (`Wedding-Card` and `Wedding-card-backend`). When you update one copy, update the other too.

## 1. Product summary

A website that sells **editable online wedding invitation templates**. Couples pick a template, pay once through Razorpay, fill in their details (names, dates, events, photos, colours) in an editor with a live preview, and publish a hosted invitation page they can share with guests.

**Roles**
- **User:** browses, buys, edits and publishes invitations, and manages them from a dashboard.
- **Admin:** manages templates, orders and users. _The admin dashboard is a later phase. Until then, templates are added by seed script._

**Repos**
- Frontend: `Wedding-Card` (Next.js)
- Backend: `Wedding-card-backend` (NestJS + PostgreSQL + Cloudflare R2)

---

## 2. Open decisions

These defaults are what the plan is built on. Change any of them before the phase that depends on it.

| # | Decision | Default in this plan | Affects |
|---|---|---|---|
| 1 | Pricing model | One-time payment per template, unlimited edits, no expiry | Phase 4 |
| 2 | Output | Hosted invite page at `/i/<slug>` (no HTML download) | Phase 6 |
| 3 | Pay before or after editing | **Pay first, then edit** (your original flow). Alternative: edit free and pay to publish | Phase 4–5 |
| 4 | Who builds templates | Developers write them as React components | Phase 2 |
| 5 | Currency | INR only | Phase 4 |
| 6 | Google login | Yes, alongside email/password | Phase 1 |
| 7 | Email provider | SMTP through Nodemailer (provider can be swapped) | Phase 1 |
| 8 | Hosting | Frontend on Vercel; backend + Postgres on Railway/Render/VPS (decide in Phase 7) | Phase 7 |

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
                                                                └─► Publish → /i/[slug]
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

Browser ──► R2 (direct upload with presigned PUT; files served from the CDN domain)
```

### 4.1 Template system (the core idea)

A template has two halves that share a `componentKey`:

| Part | Where it lives | What it is |
|---|---|---|
| Component | Frontend `src/templates/<componentKey>/index.tsx` | A React component that renders `data` |
| Manifest | Frontend `src/templates/<componentKey>/manifest.json` → synced to `Template` by the backend seed | Name, category, price, the editable fields and sample content |

A user's invitation stores only `data` (JSON). The **generic editor** reads the schema, builds the form, and shows `<Component data={draft} />` live beside it. The backend validates `data` against the schema on every save.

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

1. `POST /orders { templateSlug }`. The server looks up the price, creates a Razorpay order, stores an `Order(status=CREATED)`, and returns `{ orderId, razorpayOrderId, amount, currency, keyId }`.
2. The frontend opens Razorpay Checkout.js with those values.
3. On success, the frontend calls `POST /orders/verify { razorpayOrderId, razorpayPaymentId, razorpaySignature }`. The server checks `HMAC_SHA256(order_id|payment_id, key_secret)`, marks the order `PAID`, and creates the `Invitation` filled with `defaultData`. It returns `invitationId`.
4. `POST /webhooks/razorpay` handles `payment.captured` / `payment.failed` and is verified against the raw body with the webhook secret. It is the backup path if the user closes the tab before step 3.
5. Steps 3 and 4 are idempotent: a unique constraint on `Invitation.orderId` plus a transaction means a paid order produces one invitation, however many times it is processed.

### 4.4 Media (R2)

- `POST /media/presign { invitationId, mimeType, size }` returns `{ uploadUrl, key }`. The signature covers Content-Type and Content-Length. Only `image/jpeg|png|webp` up to 5 MB are allowed.
- The browser compresses and resizes the image (to WebP, longest side 2000 px), then PUTs it straight to R2.
- `POST /media/confirm { key }` records a `Media` row. A later cleanup job deletes uploads that were never confirmed.
- Key layout: `users/<userId>/invitations/<invitationId>/<uuid>.webp`. Template assets use `templates/<componentKey>/…`.
- Files are served from a public custom domain on the bucket (`NEXT_PUBLIC_CDN_URL`).

### 4.5 SEO

- `/`, `/templates`, `/templates/category/[category]` and `/templates/[slug]` are prerendered and cached with `"use cache"` + `cacheLife` (Next 16 Cache Components, which replaces ISR), with `generateMetadata`, canonical URLs, and generated OG images.
- `sitemap.ts` lists all public pages and active templates. `robots.ts` blocks `/dashboard`, `/api` and `/i`.
- JSON-LD: `Organization` on the landing page, `Product` (name, image, price in INR) on template pages, `BreadcrumbList` on catalog pages.
- Published invites are `noindex` by default, with an optional per-invitation setting to allow indexing.
- Performance: `next/image`, `next/font`, and a minimal client JS bundle on public pages.

---

## 5. Data model (Prisma, first version)

> The source of truth is `prisma/schema.prisma` in the backend. Built so far: `User`, `Session` (with `previousTokenHash`/`rotatedAt` for race-safe rotation) and `VerificationToken` (with a `type` enum). The sketch below is the plan for the rest.

```prisma
enum Role { USER ADMIN }
enum OrderStatus { CREATED PAID FAILED REFUNDED }
enum InvitationStatus { DRAFT PUBLISHED }

model User {
  id            String    @id @default(cuid())
  email         String    @unique
  passwordHash  String?
  name          String?
  role          Role      @default(USER)
  emailVerified DateTime?
  googleId      String?   @unique
  createdAt     DateTime  @default(now())
  updatedAt     DateTime  @updatedAt
  sessions      Session[]
  orders        Order[]
  invitations   Invitation[]
  media         Media[]
}

model Session {
  id               String   @id @default(cuid())
  userId           String
  refreshTokenHash String
  userAgent        String?
  ip               String?
  expiresAt        DateTime
  createdAt        DateTime @default(now())
  user             User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  @@index([userId])
}

model VerificationToken {      // email verification + password reset
  id        String   @id @default(cuid())
  userId    String
  type      String   // "EMAIL_VERIFY" | "PASSWORD_RESET"
  tokenHash String   @unique
  expiresAt DateTime
  usedAt    DateTime?
}

model Template {
  id             String   @id @default(cuid())
  slug           String   @unique
  componentKey   String   @unique
  name           String
  description    String
  category       String   // e.g. "hindu", "christian", "save-the-date", "minimal"
  tags           String[]
  priceInPaise   Int
  thumbnailKey   String
  previewImages  String[]
  schema         Json
  defaultData    Json
  isActive       Boolean  @default(true)
  sortOrder      Int      @default(0)
  seoTitle       String?
  seoDescription String?
  createdAt      DateTime @default(now())
  updatedAt      DateTime @updatedAt
  orders         Order[]
  invitations    Invitation[]
}

model Order {
  id                String      @id @default(cuid())
  userId            String
  templateId        String
  amountInPaise     Int
  currency          String      @default("INR")
  status            OrderStatus @default(CREATED)
  razorpayOrderId   String      @unique
  razorpayPaymentId String?     @unique
  createdAt         DateTime    @default(now())
  paidAt            DateTime?
  user              User        @relation(fields: [userId], references: [id])
  template          Template    @relation(fields: [templateId], references: [id])
  invitation        Invitation?
}

model Invitation {
  id          String           @id @default(cuid())
  userId      String
  templateId  String
  orderId     String           @unique
  slug        String           @unique
  title       String
  data        Json
  status      InvitationStatus @default(DRAFT)
  allowIndex  Boolean          @default(false)
  publishedAt DateTime?
  createdAt   DateTime         @default(now())
  updatedAt   DateTime         @updatedAt
  user        User             @relation(fields: [userId], references: [id])
  template    Template         @relation(fields: [templateId], references: [id])
  order       Order            @relation(fields: [orderId], references: [id])
  media       Media[]
  @@index([userId])
}

model Media {
  id           String      @id @default(cuid())
  userId       String
  invitationId String?
  key          String      @unique
  mimeType     String
  sizeBytes    Int
  confirmedAt  DateTime?
  createdAt    DateTime    @default(now())
  user         User        @relation(fields: [userId], references: [id])
  invitation   Invitation? @relation(fields: [invitationId], references: [id])
}

model WebhookEvent {           // dedupe Razorpay webhooks
  id         String   @id      // Razorpay event id
  type       String
  receivedAt DateTime @default(now())
}
```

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
| GET | `/templates?category=&q=&sort=&page=` | 🔓 |
| GET | `/templates/categories` | 🔓 |
| GET | `/templates/:slug` | 🔓 (includes schema + defaultData) |
| POST/PATCH/DELETE | `/admin/templates…` | 👑 _(Phase 8)_ |

**Orders & payments**
| Method | Path | |
|---|---|---|
| POST | `/orders` | 🔒 `{ templateSlug }` → Checkout.js options. The price comes from the DB, and an unpaid order is reused for 30 min. 503 `PAYMENTS_UNAVAILABLE` without keys |
| POST | `/orders/verify` | 🔒 `{ razorpayOrderId, razorpayPaymentId, razorpaySignature }` → `{ orderId, status, invitationId }`. Idempotent |
| GET | `/orders`, `/orders/:id` | 🔒 owner |
| POST | `/webhooks/razorpay` | 🔓 Raw-body HMAC, deduped by `X-Razorpay-Event-Id`; handles `payment.captured`/`order.paid` (amount-checked) |

**Invitations**
| Method | Path | |
|---|---|---|
| GET | `/invitations` | 🔒 (mine) |
| GET | `/invitations/:id` | 🔒 owner |
| PATCH | `/invitations/:id` | 🔒 owner. `{ title?, data?, baseUpdatedAt? }`; draft validation, own photos only, ≤ 200 kB, 409 `STALE_INVITATION` if `baseUpdatedAt` is outdated |
| PATCH | `/invitations/:id/slug` | 🔒 owner. Checks the slug is unique |
| GET | `/invitations/slug-available?slug=` | 🔒 |
| POST | `/invitations/:id/publish`, `/unpublish` | 🔒 owner |
| GET | `/public/invitations/:slug` | 🔓 published only |

**Media**
| Method | Path | |
|---|---|---|
| POST | `/media/uploads` | 🔒 owner of invitation. `{ invitationId, contentType, size }` → upload URL (R2 presigned, or local in dev). JPEG/PNG/WebP, ≤ 5 MB, ≤ 60 per invitation |
| POST | `/media/:id/confirm` | 🔒 owner. Checks the file arrived at the declared size → `{ id, url }` |
| DELETE | `/media/:id` | 🔒 owner |
| PUT | `/media/local/:id?token=` | 🔓 dev only: the local stand-in for the R2 PUT (HMAC token) |
| GET | `/media/files/*key` | 🔓 dev only: serves confirmed local uploads |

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
| `/dashboard` | Dynamic, noindex | My invitations + orders |
| `/dashboard/checkout/[slug]` | Dynamic, noindex | Order summary + Razorpay |
| `/dashboard/invitations/[id]/edit` | Client, noindex | Editor playground |
| `/dashboard/orders` | Dynamic, noindex | Order history |
| `/dashboard/account` | Dynamic, noindex | Profile, password |
| `/i/[slug]` | Dynamic + cache, noindex default | The published invitation |

**Editor playground**
- **Desktop:** a form panel on the left, built from the schema sections as an accordion, and a live preview on the right with a mobile/desktop toggle. **Mobile:** tabs to switch between Edit and Preview.
- Autosave 1.5 seconds after the user stops typing (debounced `PATCH`), with a "Saved / Saving…" indicator.
- Image fields use compress → presign → upload → confirm, with a progress bar.
- A Publish dialog lets the user pick a slug (with an availability check), then shows a copy-link button and WhatsApp share.

---

## 8. Environment variables

**Backend `.env`** (see `.env.example` for comments)
```
NODE_ENV=development
PORT=4000
FRONTEND_URL=http://localhost:3000
TRUST_PROXY=loopback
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
```

**Frontend `.env.local`**
```
NEXT_PUBLIC_SITE_URL=http://localhost:3000
API_URL=http://localhost:4000      # used by the /api rewrite and server components
NEXT_PUBLIC_CDN_URL=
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

> **Changes from the plan:** manifests (schema, sample data, price) live **next to the component in the frontend** instead of in a backend seed folder, so each template is one self-contained, previewable, type-checked unit. The backend still validates and stores them. There are no thumbnail images yet; they arrive in Phase 3 (screenshots of the live designs). Until the admin dashboard (Phase 8), re-running the seed overwrites a template's name and price from its manifest.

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
- [ ] **Your step:** add Razorpay **test** keys to the backend `.env`, enable auto-capture, register the webhook, then make one test payment (see the backend README)

> **Notes:** Razorpay is called with `fetch` (one endpoint, no SDK). Payments are treated as complete when the checkout signature is valid, so turn on **automatic capture** in the Razorpay dashboard, or authorised payments get refunded. Failed payment attempts are only logged, because the customer can retry on the same order; a FAILED or REFUNDED status arrives with refunds in Phase 8. Login doesn't require a verified email to buy (less friction); receipts go to the account email.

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

### Phase 6 — Publish & share
- [ ] Slug availability check + update; publish/unpublish endpoints
- [ ] `GET /public/invitations/:slug` (published only)
- [ ] Frontend `/i/[slug]` page with per-invite OG image and title ("Priya & Rahul are getting married")
- [ ] Publish dialog with copy link and WhatsApp share
- [ ] _Optional:_ RSVP form + a list of RSVPs in the dashboard

### Phase 7 — Hardening & launch
- [ ] Error and 404 pages, loading states, toasts
- [ ] Structured logging, request IDs; Helmet; CORS locked to the frontend
- [ ] Cron job to clean up unconfirmed media, and photos no longer referenced by any invitation
- [ ] Backup plan for Postgres
- [ ] Deployment: choose hosts, set production env vars, switch Razorpay to live keys, register the webhook URL, add the R2 custom domain
- [ ] Legal pages: Terms, Privacy, Refund policy (Razorpay requires these)

### Phase 8 — Admin dashboard (later)
- [ ] Admin template CRUD (upload thumbnails, edit schema/defaultData, activate/deactivate, set price)
- [ ] Orders list + refunds, users list, revenue summary

---

## 10. Testing strategy

- **Backend:** unit tests for the auth service, payment signature checks and `schemaToZod`. e2e tests (Vitest + Supertest against a test database) for auth, the full order → verify → invitation path, and invitation ownership.
- **Frontend:** component tests for the form generator. Playwright test for the main path: browse → buy → (Razorpay test mode) → edit → publish.
- Use Razorpay **test mode** keys everywhere until launch.

## 11. Risks & notes

- **Template quality drives sales.** Budget real design time for each template, and keep them all original.
- **Schema changes after launch:** if a template's schema changes, existing invitations still hold old data. Keep `schema.version` and write small migration functions, or only make additive changes.
- **Image-heavy invites:** compress every image on the client, serve from the CDN, and lazy-load galleries.
- **Razorpay account activation** needs live website and legal pages. Start that process early in Phase 7.

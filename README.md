# Wedding-card-backend

The API for the online wedding invitation marketplace: auth, templates, Razorpay orders, invitations and media uploads.
It's built with **NestJS 12**, **PostgreSQL** with **Prisma 7**, and **Cloudflare R2**.

The frontend lives in [Wedding-Card](https://github.com/Bobby-choudhary4700/Wedding-Card). The product and build plan is in [PLAN.md](PLAN.md).

## Requirements

- Node.js ≥ 20.19 and pnpm 11 (`npm i -g pnpm`)
- PostgreSQL: a local install, **or** Docker (`docker compose up -d` starts Postgres 18 with the credentials from `.env.example`)

## Setup

```bash
pnpm install                 # installs deps and generates the Prisma client
cp .env.example .env         # then edit DATABASE_URL if you're not using Docker's defaults
```

If you use a local PostgreSQL install, create the database once:

```bash
psql -U postgres -c "CREATE DATABASE wedding;"
```

Then point `DATABASE_URL` at it, for example `postgresql://postgres:YOUR_PASSWORD@localhost:5432/wedding`.

Finish the `.env` and prepare the database:

```bash
# 1. Generate a JWT secret and paste it into JWT_ACCESS_SECRET in .env
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"

# 2. Create the tables
pnpm db:deploy

# 3. Optional: set ADMIN_EMAIL and ADMIN_PASSWORD (≥ 12 chars) in .env, then
pnpm db:seed
```

Email works without any setup: with `SMTP_URL` empty, verification and password-reset emails (including their links) are printed in the API's terminal.
Google sign-in turns on when you set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. The authorised redirect URI is `http://localhost:3000/api/v1/auth/google/callback`.

## Run

```bash
pnpm start:dev               # http://localhost:4000/v1 (restarts on file changes)
curl http://localhost:4000/v1/health
# {"status":"ok","database":"up","uptime":3}
```

The app refuses to start if a required environment variable is missing or invalid, and it names each one.

## Scripts

| Command | What it does |
|---|---|
| `pnpm start:dev` | Dev server with watch |
| `pnpm build` / `pnpm start:prod` | Compile to `dist/` / run the compiled app |
| `pnpm test` | Unit tests (Vitest) |
| `pnpm test:e2e` | HTTP tests against the real app. **Needs the database** |
| `pnpm typecheck` / `pnpm lint` / `pnpm format` | tsc / oxlint / Prettier |
| `pnpm db:migrate --name <change>` | Create and apply a migration from `prisma/schema.prisma` |
| `pnpm db:deploy` | Apply pending migrations (CI/production) |
| `pnpm db:generate` / `pnpm db:studio` | Regenerate the Prisma client / open Prisma Studio |
| `pnpm db:seed` | Sync the starter designs in `templates/`, and create or refresh the admin user |
| `pnpm templates:check` | Validate the starter designs (no database needed) |

## Project layout

```
src/
  main.ts                 bootstrap (reads PORT)
  app.module.ts           root module
  app.setup.ts            global HTTP setup: logger, request ids, Helmet, /v1 versioning, Zod validation, error format, CORS
  config/env.schema.ts    every env var, validated at startup
  common/                 error-format filter, AppLogger, request-id middleware
  prisma/                 global PrismaService (pg driver adapter)
  modules/<feature>/      one folder per feature (health, then auth, templates, orders, …)
  generated/prisma/       generated Prisma client (git-ignored)
prisma/
  schema.prisma           data model
  migrations/             versioned migrations
prisma.config.ts          Prisma CLI config (schema path, DATABASE_URL)
test/                     e2e tests
```

## API conventions

- Every route is under `/v1`. `GET /health` also works without a version, for load balancers.
- Errors always look like `{ "error": { "code": "NOT_FOUND", "message": "…", "details"?: … } }`.
- Request bodies are validated with Zod. Invalid input returns `400` with `code: "VALIDATION_ERROR"` and a `details` list of `{ path, message }`.
- Every route requires sign-in unless it's marked `@Public()`. The session lives in two httpOnly cookies: `access_token` (15-minute JWT) and `refresh_token` (30-day opaque token that rotates on each refresh).

## Logs and request ids

- Every response carries an `X-Request-Id` header (a well-formed id from an upstream proxy is kept). Log lines written while handling a request include it, so one id finds everything that happened.
- Each request is logged once when it finishes: method, path (never the query string, which can carry tokens), status, duration, IP and user id. Health checks log at debug level.
- `LOG_FORMAT=json` (the production default) writes one JSON object per line; `text` is the readable local format. Values under keys such as `password`, `token` and `cookie` are masked.
- Security headers come from Helmet. CORS allows only `FRONTEND_URL` (the browser normally goes through the site's `/api` rewrite and doesn't need CORS at all).

## Scheduled maintenance

`MaintenanceService` runs every hour in each API instance (every step is idempotent, so several instances are fine):

- deletes uploads never confirmed within an hour,
- deletes photos older than 24 hours that none of the owner's invitations reference any more (this also frees slots under the 60-photo limit),
- deletes expired sessions and used or expired email links.

It doesn't run when `NODE_ENV=test`.

## Templates

A design is **one HTML page** (a Liquid template) with a manifest block for its fields and sample content, plus uploaded files. **How to write one: [templates/README.md](templates/README.md).**

- **Admins add designs** in the dashboard (`/admin/templates/new`): paste the HTML, check it, preview it, create it (hidden), upload its files, then make it visible.
- **Starter designs** live in this repo, in `templates/<slug>/template.html` and `templates/<slug>/assets/`. `pnpm db:seed` syncs them (`TEMPLATES_DIR`, default `./templates`) and `pnpm templates:check` validates them. Uploading their files needs R2, or writes to `LOCAL_UPLOADS_DIR` locally.

The manifest's name, description, category, tags, price, order and SEO text are only **starting values**: once a design exists, the admin dashboard owns them and the seed leaves them alone (it still syncs the page, schema, sample data, share text, files and thumbnail). To copy them from the manifests again, run `SEED_RESET_CATALOG=1 pnpm db:seed`.

Every rendered page (catalog sample, editor preview, live invitation) is served with a CSP that **sandboxes** it: no origin, no cookies, no network requests, only its own files, Google Fonts and map/video frames. Customer content is always HTML-escaped.

| Method & path | Notes |
|---|---|
| `GET /v1/templates?category=&q=&sort=&page=&pageSize=` | Active templates. `sort`: `featured` (default), `newest`, `price-asc`, `price-desc` |
| `GET /v1/templates/categories` | Every category, with how many templates it has |
| `GET /v1/templates/:slug` | One template, including its schema and sample data. `404 TEMPLATE_NOT_FOUND` |
| `GET /v1/templates/:slug/page` | The design rendered with its sample content (HTML) |

## Payments (Razorpay)

Setup, in **test mode** first:

1. Razorpay Dashboard → Account & Settings → **API Keys** → generate test keys. Put them in `.env` as `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`.
2. Account & Settings → **Payment capture** → turn on **automatic capture**. We treat a payment as complete when its checkout signature is valid; payments that are only authorised get refunded by Razorpay.
3. **Webhooks** → add `https://<your api host>/v1/webhooks/razorpay` with the events `payment.captured`, `order.paid`, `payment.failed`, `refund.created`, `refund.processed` and `refund.failed`, and a secret of your choice. Put that secret in `RAZORPAY_WEBHOOK_SECRET`. Locally, Razorpay can't reach localhost; use a tunnel (for example `cloudflared tunnel --url http://localhost:4000`) or rely on `/orders/verify`, which completes test payments by itself.
4. Restart the API, buy a design on the site, and pay with one of Razorpay's test cards or UPI IDs (see Razorpay's "test card details" docs).

Without keys, `POST /v1/orders` answers `503 PAYMENTS_UNAVAILABLE` and the site shows a friendly message.

| Method & path | Notes |
|---|---|
| `POST /v1/orders` | `{ templateSlug }` → options for Checkout.js. The price comes from the database |
| `POST /v1/orders/verify` | Checkout's signed response → `{ orderId, status: "PAID", invitationId }`. Safe to repeat |
| `GET /v1/orders`, `GET /v1/orders/:id` | The signed-in user's orders |
| `POST /v1/webhooks/razorpay` | Razorpay → us. Signature-checked, deduplicated, amount-checked |
| `GET /v1/invitations`, `GET /v1/invitations/:id` | The signed-in user's invitations (created on payment) |

## Photo uploads

Photos go straight from the browser to storage: `POST /v1/media/uploads` gives a short-lived upload URL, the browser PUTs the file, then `POST /v1/media/:id/confirm`.

- **Development without R2:** files are stored in `LOCAL_UPLOADS_DIR` (default `./uploads`, git-ignored) and served at `/api/v1/media/files/…`. Nothing to set up.
- **With R2** (required in production): set `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` and `R2_PUBLIC_URL` (the bucket's public custom domain). Then add a **CORS rule** to the bucket (R2 → bucket → Settings → CORS policy), so browsers may PUT to it:

  ```json
  [{ "AllowedOrigins": ["http://localhost:3000", "https://your-site.example"],
     "AllowedMethods": ["PUT"], "AllowedHeaders": ["content-type"], "MaxAgeSeconds": 3600 },
   { "AllowedOrigins": ["*"], "AllowedMethods": ["GET"], "MaxAgeSeconds": 86400 }]
  ```

  The second rule lets invitation pages load fonts from the bucket: they're sandboxed, so their origin is `null` and only `*` matches.

| Method & path | Notes |
|---|---|
| `POST /v1/media/uploads` | `{ invitationId, contentType, size }`. JPEG/PNG/WebP, ≤ 5 MB, ≤ 60 per invitation |
| `POST /v1/media/:id/confirm` | → `{ id, url }` once the file has arrived |
| `DELETE /v1/media/:id` | Deletes the file |
| `PATCH /v1/invitations/:id` | Editor autosave: `{ title?, data?, baseUpdatedAt? }` |

## Publishing

| Method & path | Notes |
|---|---|
| `GET /v1/invitations/slug-available?slug=` | Is this link free (and well-formed)? |
| `PATCH /v1/invitations/:id/slug` | `{ slug }` → 409 `SLUG_TAKEN` if someone has it, `SLUG_RESERVED` for `www`, `api`, `admin`, … |
| `POST /v1/invitations/:id/publish` | `{ allowIndex? }`. 400 `VALIDATION_ERROR` lists the missing required fields |
| `POST /v1/invitations/:id/unpublish` | Back to draft; the link stops working |
| `POST /v1/invitations/:id/preview` | `{ data }` → `{ html }`: the editor's preview of unsaved content |
| `GET /v1/public/invitations/:slug` | Public: the published content (JSON, used by the share image) |
| `GET /v1/public/invitations/:slug/page` | Public: the invitation page guests see at `https://<slug>.<INVITE_HOST>/` |

Invitations live on subdomains: `https://<slug>.<INVITE_HOST>/` (`INVITE_HOST` defaults to `FRONTEND_URL`'s host without `www.`; locally `http://<slug>.localhost:3000`). Because subdomains are same-site, the API refuses state-changing requests whose `Origin` isn't `FRONTEND_URL` (403 `FORBIDDEN_ORIGIN`).

## Auth endpoints

| Method & path | Notes |
|---|---|
| `POST /v1/auth/register` | `{ name, email, password }` → `201 { user }` and session cookies. `409 EMAIL_TAKEN` |
| `POST /v1/auth/login` | `{ email, password }` → `{ user }` and cookies. `401 INVALID_CREDENTIALS` |
| `POST /v1/auth/refresh` | Uses the refresh cookie. Rotates it and returns `{ user }`. `401 INVALID_REFRESH_TOKEN` |
| `POST /v1/auth/logout` | Revokes this device's session and clears cookies (`204`) |
| `GET /v1/auth/me` | `{ user }`. `401 UNAUTHENTICATED` / `TOKEN_EXPIRED` |
| `POST /v1/auth/verify-email` | `{ token }` from the emailed link |
| `POST /v1/auth/resend-verification` | Signed in. `204` |
| `POST /v1/auth/forgot-password` | `{ email }` → always `204` |
| `POST /v1/auth/reset-password` | `{ token, password }` → `204`. Signs out every device |
| `GET /v1/auth/google?next=/path` | Redirects to Google, then back to `/api/v1/auth/google/callback` |

## Admin dashboard

Admins sign in on the site as usual and open `/admin` (an **Admin** link appears in the header). The first admin comes from `ADMIN_EMAIL` / `ADMIN_PASSWORD` and `pnpm db:seed`. A role change takes effect at the user's next sign-in.

- **Refunds** are full refunds through Razorpay. They delete the customer's invitation and photos, email the customer, and can't be undone. They're idempotent: a retry or double click never refunds twice. Refunds made in the Razorpay dashboard are picked up by the refund webhooks.
- **Deleting an account** (when a customer asks; the Privacy Policy promises it within 30 days) deletes invitations, photos and sign-ins and anonymises the user. Orders stay as records for tax purposes. Admin accounts can't be deleted this way.
- **Designs**: add new ones (HTML pages, see [Templates](#templates)), replace a design's page (refused if customers' invitations would stop validating), upload its files, and edit name, description, price, category, tags, visibility, order and SEO text. A hidden design can't be bought, but invitations made with it keep working. Designs nobody has ordered can be deleted.

| Method & path | Notes |
|---|---|
| `GET /v1/admin/stats` | Revenue, sales per day (30 days), sales by design, counts |
| `GET /v1/admin/orders?status=&q=&page=` | `status`: `completed` (default), `paid`, `refunded`, `abandoned`, `all` |
| `GET /v1/admin/orders/:id`, `POST /v1/admin/orders/:id/refund` | Detail; full refund |
| `GET /v1/admin/users?q=&page=`, `GET /v1/admin/users/:id`, `DELETE /v1/admin/users/:id` | Customers; delete an account |
| `GET /v1/admin/templates`, `PATCH /v1/admin/templates/:id` | Designs; catalog fields |
| `POST /v1/admin/templates/check`, `POST /v1/admin/templates/preview` | Check / preview a page (nothing saved) |
| `POST /v1/admin/templates`, `GET /v1/admin/templates/:id`, `PUT /v1/admin/templates/:id/html`, `DELETE /v1/admin/templates/:id` | Create (hidden), detail, replace the page, delete (only without orders) |
| `PUT /v1/admin/templates/:id/assets/:name`, `DELETE …` | Upload a file (raw body) / delete it. `thumbnail.*` is the catalog picture |

## Deploying

The API and Postgres run on **Render** (`render.yaml`), the site on **Vercel**. Both in Singapore, the closest region to India. Do the steps in this order; use Razorpay **test** keys until everything works.

### 1. Before you start

- A domain for the site, e.g. `your-site.example`, and one for photos, e.g. `cdn.your-site.example`. Invitations use subdomains of the site (`raj-weds-khushi.your-site.example`), so the domain needs a **wildcard DNS record** (`*.your-site.example`) pointing at Vercel.
- **Cloudflare R2:** a bucket, an API token with read/write on it, and the bucket connected to the photo domain (bucket → Settings → Custom domains). Add the CORS rule from [Photo uploads](#photo-uploads) with your site's origin.
- **SMTP** from any email provider (Resend, Postmark, Brevo, Amazon SES, …), as an `smtps://` URL.
- **Razorpay** test keys and a webhook secret you make up.

### 2. API and database on Render

1. Render → **New → Blueprint** → this repository. Render creates `wedding-db` and `wedding-api` from `render.yaml`.
2. Fill in the values it asks for. `FRONTEND_URL` is the site's final address (`https://your-site.example`). If you don't know it yet, use the Vercel address and change it in step 5.
3. The first deploy builds, runs the migrations (`preDeployCommand`), and goes live only when `/health` reports the database as up. Open `https://wedding-api.onrender.com/health` (your service's address) to check.

The API refuses to start in production without SMTP, R2 and all three Razorpay values, and the deploy log names whatever is missing.

### 3. Seed the designs and the admin user

The seed runs from your machine: it creates the admin user and syncs the starter designs in `templates/`.

1. Render → `wedding-db` → **Access Control**: add your current IP.
2. Copy the database's **External** connection string, then, in this repo:

   ```sh
   DATABASE_URL="<external connection string>" \
   ADMIN_EMAIL="you@your-site.example" ADMIN_PASSWORD="<a long password>" \
   R2_ACCOUNT_ID=… R2_ACCESS_KEY_ID=… R2_SECRET_ACCESS_KEY=… R2_BUCKET=… \
   pnpm db:seed
   ```

   The R2 values are needed to upload the designs' files.
3. Remove your IP from the access list again (the next Blueprint sync also resets it).

After that, add and edit designs in the admin dashboard; run the seed again only when a starter design in `templates/` changes.

### 4. Site on Vercel

Import the `Wedding-Card` repo and set these (Production) environment variables before the first build, since the `/api` rewrite is fixed at build time:

| Variable | Value |
|---|---|
| `API_URL` | `https://wedding-api.onrender.com` (your Render address, no trailing slash) |
| `NEXT_PUBLIC_SITE_URL` | `https://your-site.example` |
| `NEXT_PUBLIC_CDN_URL` | `https://cdn.your-site.example` |
| `NEXT_PUBLIC_INVITE_HOST` | Optional, same as the API's `INVITE_HOST` (default: the site's host without `www.`) |

Then add your domain under the project's **Domains**, plus the wildcard `*.your-site.example` for invitations. Vercel issues wildcard certificates only when the domain uses Vercel's nameservers.

### 5. Connect the pieces

- **Render:** set `FRONTEND_URL` to the final site address if it changed.
- **Razorpay** → Webhooks → `https://wedding-api.onrender.com/v1/webhooks/razorpay` (straight to the API), secret = `RAZORPAY_WEBHOOK_SECRET`, events `payment.captured`, `order.paid`, `payment.failed`, `refund.created`, `refund.processed` and `refund.failed`. Turn on **automatic capture**.
- **Google sign-in (optional):** authorised redirect URI `https://your-site.example/api/v1/auth/google/callback`.

### 6. Check the client IP

Rate limits key on the visitor's IP, which reaches the API through Vercel and Render's proxy (`TRUST_PROXY=2`). Once:

1. Sign in on the live site.
2. Render → `wedding-api` → **Logs**, find the `POST /v1/auth/login` line and compare its `ip` with your public IP (search "what is my IP").

If it matches, you're done. If it shows another address, and a friend on another network gets the same one, Vercel isn't forwarding visitors' IPs on the `/api` rewrite, and all visitors share one rate limit. Fix that before launch: forward the visitor's address explicitly from the site to the API.

Direct calls to the `onrender.com` address skip Vercel, so a caller there can choose the IP the rate limiter sees. Rate limits are a brake, not a lock, so this is acceptable for now.

### 7. Go live

Switch to Razorpay **live** keys and a live webhook (Razorpay activates live mode after reviewing the site, which needs the legal pages). Make one real purchase and refund it.

## Backups

Render Postgres on a paid instance (as in `render.yaml`) keeps continuous backups:

- **Point-in-time recovery:** restore to any moment in the last 3 days (Hobby workspace) or 7 days (Pro and up), except the last 10 minutes. A restore creates a **new** database, so you can inspect it, then point `DATABASE_URL` at it.
- **Logical exports:** on-demand dumps from `wedding-db` → **Recovery**, kept for 7 days.

The routine:

- **Before any deploy with a migration** that changes or removes data, create a logical export.
- **Monthly**, download a logical export and keep it somewhere outside Render (a private bucket or drive). Render deletes all backups along with a deleted database, so an off-Render copy is the only protection against that.
- **Once, before launch**, rehearse a restore: point-in-time restore to a new instance, check that orders and invitations are there, then delete it.

Photos in R2 aren't covered by these backups. Invitations keep working from the database alone, but customers' photos can't be recovered if the bucket is deleted, so protect the bucket and its API token.

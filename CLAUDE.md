# CLAUDE.md

> **This repo: Wedding-card-backend — the NestJS API.** Its sibling is `../Wedding-Card`.

Guidance for Claude Code in this project. **Starting a new chat? Read [HANDOFF.md](HANDOFF.md) first:** it says where things stand, what's open, and what's already decided. The full product and build plan is in [PLAN.md](PLAN.md). Read it before starting a new phase, and tick off tasks there when you finish them. Update HANDOFF.md at the end of each working session.

**CLAUDE.md, PLAN.md and HANDOFF.md are copied in the website and API repos** (PLAN.md and HANDOFF.md in `../Trackbud-admin` too, which has its own CLAUDE.md). When you change one, make the same change in the sibling repos, except for the repo line above and the Commands section of CLAUDE.md.

## What we are building

A marketplace for **online wedding invitation templates** (similar in concept to missingpieceinvites.com, but with our own original designs). Users browse templates, buy one through **Razorpay**, customise it in an **editor playground**, and publish it as a hosted invite page on its own subdomain, `https://<slug>.<site>/`.

There are two roles: `USER` and `ADMIN`. Admins work in the **admin app**, a separate Vite + React SPA on Cloudflare (repo `Trackbud-admin`, Phase 11): designs, orders and refunds, customers, invitation links, the activity log. Admins add new designs there as single HTML pages; no deploy needed.

## Workspace layout

```
Online Wedding/            (plain folder, not a git repo)
├── Wedding-Card/          Frontend repo  → github.com/Bobby-choudhary4700/Wedding-Card
├── Wedding-card-backend/  Backend repo   → github.com/Bobby-choudhary4700/Wedding-card-backend
└── Trackbud-admin/        Admin app repo → github.com/Bobby-choudhary4700/WedingCard-admin
```

The admin repo was renamed on GitHub to `WedingCard-admin` (2026-12-12); the local folder is still `Trackbud-admin`.

These are **three independent git repos**, each versioned on its own. Run git commands inside the repo you changed, and commit each repo separately. Do not create a monorepo or a shared package unless the user asks.

## Stack

| | Frontend (`Wedding-Card`) | Backend (`Wedding-card-backend`) |
|---|---|---|
| Framework | Next.js **16** (App Router, Turbopack, `cacheComponents`) | NestJS **12** (ESM) |
| UI | Tailwind CSS **4** + shadcn/ui (`base-nova` style, built on **Base UI**) | — |
| Forms / validation | React Hook Form + Zod 4 | **Zod 4** via Nest's `StandardSchemaValidationPipe` (no class-validator) |
| Data | TanStack Query (client), `fetch` in server components | Prisma **7.10.1** ORM + PostgreSQL |
| Storage | uploads straight to R2 via presigned URL | Cloudflare R2 (S3 API, `@aws-sdk/client-s3`) |
| Payments | Razorpay Checkout.js | Razorpay REST API via `fetch` (no SDK) + webhooks |
| Tests | Playwright (browser tests in `e2e/`) | Vitest + Supertest |

- Package manager: **pnpm 11** in both repos. Node ≥ 20.19.
- Postgres: either a local install, or `docker compose up -d` in the backend repo.

## These versions are newer than your training data

Check the installed package's docs and types before writing code from memory.

- **NestJS 12 is ESM-only.** Relative imports end in `.js` (`./app.module.js`). Use `import.meta.dirname` instead of `__dirname`. Tests use Vitest (`vi.fn()`, not `jest.fn()`). Docs: https://docs.nestjs.com/llms.txt. Nest 12 has first-party packages (`@nestjs/throttler`, `@nestjs/webhooks`, `@nestjs/mail`, `@nestjs/storage`, and more). Check them before adding a third-party library.
- **Next.js 16:** read `node_modules/next/dist/docs/` (see the frontend's `AGENTS.md`). `middleware.ts` is now **`proxy.ts`**. With `cacheComponents` on, cache with `"use cache"` + `cacheLife()` / `cacheTag()` instead of `export const revalidate`.
- **Prisma 7 is pinned at 7.10.1.** npm's `latest` tag points to an 8.0 release candidate, so don't upgrade casually. The generator is `prisma-client`, and it outputs to `src/generated/prisma` (git-ignored, rebuilt on install). Import from `../generated/prisma/client.js`. The DB URL lives in `prisma.config.ts`, not in `schema.prisma`. The client needs the `@prisma/adapter-pg` driver adapter.
- **pnpm 11** blocks dependency build scripts. Approve them under `allowBuilds:` in `pnpm-workspace.yaml`.
- **Tailwind 4** is configured in CSS (`src/app/globals.css`). There is no `tailwind.config.js`.
- **shadcn `base-nova`** components wrap **Base UI**, not Radix. Use the `render` prop where Radix used `asChild`. For a link styled as a button, use `<Link className={buttonVariants()}>`. `cn` comes from shadcn's `cn` package, re-exported by `@/lib/utils`.

## Commands

Run from `Wedding-card-backend/`:

| Task | Command |
|---|---|
| Install (also generates the Prisma client) | `pnpm install` |
| Dev server with watch (http://localhost:4000/v1) | `pnpm start:dev` |
| Build / run the build | `pnpm build` / `pnpm start:prod` |
| Unit tests (`src/**/*.spec.ts`) | `pnpm test` |
| e2e tests (`test/**/*.e2e-spec.ts`, **needs the database**; applies migrations first) | `pnpm test:e2e` |
| Type check / lint / format | `pnpm typecheck` / `pnpm lint` / `pnpm format` |
| New migration from schema changes | `pnpm db:migrate --name <change>` |
| Apply migrations (CI / prod) | `pnpm db:deploy` |
| Regenerate the Prisma client | `pnpm db:generate` |
| Sync the starter designs (`templates/`) and create/refresh the admin user | `pnpm db:seed` |
| Validate the starter designs (no DB needed) | `pnpm templates:check` |
| Test accounts for the frontend's browser tests | `pnpm e2e-users promote <x>@e2e.test` / `pnpm e2e-users paid-order <x>@e2e.test` (a fixture paid order for receipt tests) / `pnpm e2e-users published-invitation <x>@e2e.test` (a paid order plus a published invitation; prints `<id> <slug>`) / `pnpm e2e-users cleanup` (only touches `@e2e.test` accounts; refuses in production) |
| Local Postgres via Docker (optional) | `docker compose up -d` |

Before you present backend work, run `pnpm typecheck && pnpm lint && pnpm test`, plus `pnpm test:e2e` when the database is available.

## Core architecture rules

1. **A design is one HTML page, stored in the database.** Admins add and replace designs in the admin app (`/templates`); the starter designs live in the backend's `templates/<slug>/template.html` and are synced by `pnpm db:seed`. The authoring guide is the backend's [templates/README.md](../Wedding-card-backend/templates/README.md).
   - The page is a Liquid template (LiquidJS) with a `<script type="application/json" id="wc-manifest">` block: the field `schema` (format v1), sample `defaultData` (must pass publish validation), optional `share` patterns and catalog defaults.
   - Everything is checked by `analyzeTemplate()` (backend `src/modules/templates/template-html.ts`) before it's stored: every variable is a schema field, no placeholders inside `<script>` or `on…` attributes, no `include`/`render`, and it renders with the sample content and with a blank draft.
   - Rendering is server-side only (`renderPage()`, via `TemplatePagesService`): customer content is always HTML-escaped (even through `raw`), `javascript:` links are neutralised, colours must be `#rrggbb`. Scripts read content from the `#wc-data` JSON the platform injects.
   - **Every rendered page is sandboxed**: CSP `sandbox allow-scripts allow-popups` (opaque origin, no cookies), `connect-src 'none'`, sources limited to the asset origin, Google Fonts and map/video frames. In the frontend, `srcdoc` previews use `PAGE_SANDBOX` (`@/lib/page-sandbox`) and never `allow-same-origin`. Don't loosen either.
   - Files (images, fonts, …) are uploaded per design (`TemplateAsset`, key `templates/<id>/<hash>-<name>`) and referenced as `{{ 'name' | asset_url }}`. `thumbnail.*` is the catalog picture.
   - The schema format and validator are in the backend at `src/modules/templates/template-schema.ts`, mirrored as TypeScript types in the frontend's `src/lib/template-schema.ts`. Keep the two in sync.
   - Replacing a design's page is refused (409 `TEMPLATE_INCOMPATIBLE`) if any existing invitation would stop validating. Keep field keys and types stable.
2. **A user's content is JSON** (`Invitation.data`). The backend validates it against the template schema on every save, and renders it into the design's page.
3. **The editor is generic.** It builds its form from the schema. Never write a template-specific editor.
4. **The frontend talks to the API through a Next.js rewrite** (`/api/*` → `API_URL`), and the admin app through its Cloudflare Worker (same `/api/*` path). This keeps auth cookies same-origin and avoids CORS. Don't call the backend's origin directly from the browser.

## Security rules (non-negotiable)

- **Payment amounts come from the database on the server.** Never trust a price, amount or template ID total sent by the client.
- An order becomes `PAID` only after verifying the Razorpay HMAC signature (in `/orders/verify` or the webhook). Verify webhooks against the **raw** request body. Payment handling must be idempotent, so one order produces exactly one invitation.
- Auth uses httpOnly, Secure, SameSite=Lax cookies. Never put tokens in `localStorage`. Store refresh tokens hashed and rotate them on every use.
- Hash passwords with argon2. Rate-limit auth endpoints.
- Every invitation and media endpoint must check ownership (`userId`), not just that the user is logged in. Admin routes use `@Roles('ADMIN')` + `RolesGuard`.
- The `?next=` redirect after login must be a relative path that starts with `/`. Reject anything else to prevent open redirects.
- Presigned R2 uploads must sign Content-Type and Content-Length, and only allow image types up to the size limit.
- Never commit `.env` files. Keep a `.env.example` up to date in each repo.

## Conventions

**Backend**
- One feature module per domain under `src/modules/<name>/`: `health`, `auth`, `users`, `templates`, `orders`, `payments`, `invitations`, `media`, `mail`, `maintenance` (scheduled jobs), `admin` (the back office: its own read queries, and changes through the domain services). Cross-cutting code goes in `src/common/`, config in `src/config/`, and Prisma in `src/prisma/`.
- Controllers stay thin and services hold the logic. Inject the global `PrismaService`; don't create new Prisma clients.
- Validate every input with a Zod schema on the parameter: `@Body({ schema: createXSchema })`, `@Query({ schema })`, `@Param('id', { schema })`. The global pipe (in `src/app.setup.ts`) turns failures into `VALIDATION_ERROR`. `z.object` strips unknown keys; use `z.strictObject` to reject them instead. Put schemas next to the module in `<name>.schemas.ts`, and export the inferred types.
- **Error format** (`src/common/filters/all-exceptions.filter.ts`): `{ "error": { "code", "message", "details"? } }`. Throw Nest HTTP exceptions; set a specific code with `new ConflictException({ code: 'SLUG_TAKEN', message })`. Unknown errors become a generic 500 and are only logged.
- Add any new env var to `src/config/env.schema.ts` **and** `.env.example`. Read config with `ConfigService<Env, true>` and `.get('X', { infer: true })`; never read `process.env` directly.
- Routes are URI-versioned (`/v1/...`, default version 1). `src/app.setup.ts` holds the global HTTP setup and is shared with the e2e tests. Add new global setup there, not in `main.ts`.
- Store money as integer **paise** (`priceInPaise`). Never use floats.
- **Logging:** use Nest's `Logger` (`new Logger(MyService.name)`); `AppLogger` adds the request id and writes JSON in production. Pass data as a structured object after the message (`this.logger.log('Order paid', { orderId })`), never interpolated secrets. Keys like `password`, `token` and `cookie` are masked, but don't rely on it. Never log full URLs with query strings.
- **Scheduled jobs** live in `MaintenanceService` (`@Cron`). They must be idempotent (every API instance runs them) and skip `NODE_ENV=test`. e2e tests share the development database, so never call a job unscoped from a test.
- Schema changes go through `pnpm db:migrate` (versioned migrations). Never edit the database by hand.

**Frontend**
- Server components by default. Add `"use client"` only for interactive parts (editor, checkout, forms).
- Every password field is a `<PasswordInput>` (`@/components/auth/password-input`), never a bare `<Input type="password">`. It adds the eye button that shows what was typed (labelled "Show password", `aria-pressed`), and hides the password again when its form is submitted.
- Read env through `@/lib/env/public` (`NEXT_PUBLIC_*`) or `@/lib/env/server` (`server-only`). Brand name and site settings live in `@/config/site`.
- Design tokens are in `src/app/globals.css` (ivory, rose and gold palette; `font-heading` is Cormorant Garamond, `font-sans` is Geist). Use the semantic classes (`bg-primary`, `text-muted-foreground`, `text-gold`); never hard-code hex colours in components.
- Public pages (`/`, `/templates`, `/templates/[slug]`) are prerendered and cached, and export `generateMetadata` with their own `alternates.canonical` (never set a canonical in a layout). Catalog data comes **only** from `@/lib/api/catalog` (`'use cache'`, `cacheLife` per branch, tag `templates`). Only one `cacheLife()` call may run per invocation, and it takes a literal profile name.
- Route groups: `app/(site)` has the header and footer; `app/(bare)` is full-screen (previews and the editor). Dynamic routes export `generateStaticParams` (from `@/lib/api/static-params`, which falls back to the starter designs) and await `params` **outside** `<Suspense>`. Anything that reads cookies or `searchParams` goes **inside** `<Suspense>`.
- Prefer zero-JS markup on public pages (for example `<details>` over an accordion), and lazy facades for heavy embeds (see `live-preview-frame.tsx`). Check Lighthouse after big changes; the target is 90+.
- Structured data goes through `<JsonLd>` (`@/components/seo/json-ld`), which escapes `<`.
- `/dashboard/*` and `/login`-style pages are `noindex`. Published invites are `noindex` by default (the API sets the robots tag).
- Designs must render correctly from their `defaultData` alone, because the catalog preview uses it (`analyzeTemplate` enforces it).
- **Legal pages** (`/terms`, `/privacy`, `/refund-policy`, `/shipping-policy`, `/contact`) take every business detail and the refund window from `@/config/legal`. Never hard-code a business name, address or contact in a page. While `legalConfig.isPlaceholder` is true they show a draft notice, are `noindex` and stay out of the sitemap. If a feature changes what data we collect (analytics, RSVPs, new cookies) or what we promise, update the Privacy Policy or Terms in the same change.
- **Errors and 404s:** `app/(site)/not-found.tsx` and `app/(site)/error.tsx` keep the site header; `app/not-found.tsx` (unmatched URLs), `app/error.tsx` (app/(bare) pages) and `app/global-error.tsx` don't. Invitation subdomains have their own guest-facing 404 and "didn't load" pages (`app/invite-page/[slug]/route.ts`). Error props are `{ error: unknown, retry }` in Next 16 (not `reset`). Server data loaders should **throw** on API failures and return null only for a real 404, so guests see "didn't load, try again" during an outage, not "not found".

**Both**
- TypeScript `strict` mode and Prettier. Lint with ESLint in the frontend and oxlint in the backend.
- Keep changes scoped to the current phase in PLAN.md. If a change affects the API contract, update both repos and the API section of PLAN.md.

## Auth in code

Full design: PLAN.md §4.2.

**Backend**
- Every route requires sign-in by default (global `JwtAuthGuard`). Mark public routes with `@Public()`, restrict roles with `@Roles('ADMIN')`, and read the caller with `@CurrentUser() user: AuthUser` (`{ id, role, sessionId }`). All of these come from `src/modules/auth/decorators/auth.decorators.ts`.
- The guard also checks, on every request, that the token's session still exists and the account isn't suspended or deleted, and takes `role` from the database, not the token (`SessionCheckService`, cached 30 s per instance). After deleting sessions or changing a user's role or status, call `sessionCheck.forgetUser(id)` / `forgetSession(id)` so this instance notices at once.
- Suspended accounts can't sign in: `startSession()` throws `accountSuspended()` (403 `ACCOUNT_SUSPENDED`), and refresh and `/auth/me` refuse them too.
- Return users only through `toPublicUser()` (`src/modules/users/users.service.ts`), never a raw Prisma `User`.
- Send email through `MailService`. Without `SMTP_URL` it prints messages (and their links) to the log.
- Sensitive endpoints get `@Throttle({ default: AUTH_ROUTE_LIMIT })`.
- Redirect targets from users go through `safeNextPath()` (`src/common/safe-next-path.ts`). The frontend has an identical copy; keep them in sync.
- In e2e tests, use `createTestApp()` from `test/utils/test-app.ts`. It captures emails (`t.mail.lastTokenFor(email)`), and every test user's email ends in `@e2e.test`, so cleanup only deletes test users.

**Frontend**
- Server: `getCurrentUser()` returns the user or null, and `requireUser(path)` returns the user or redirects to /login (`@/lib/auth/session`). Both read cookies, so render them inside `<Suspense>`.
- Browser: use `apiFetch()` (`@/lib/api/client`) for every API call. It throws `ApiError` (with `.code` and `.fieldIssues`), and refreshes once and retries when it gets a 401.
- `src/proxy.ts` refreshes expired access tokens before pages render and gates `/dashboard/*`. Add new protected sections to its `isProtected` check, and still call `requireUser()` in the page.
- Whenever the signed-in user changes (sign in, sign up, sign out, account deletion), navigate with `await reloadAs(path)` (`@/lib/auth/reload-as`), a full page load. A client-side `router.replace` + `refresh` isn't enough: with Cache Components, Next keeps visited pages alive in React `<Activity>` with their state, so the previous user's pages could come back (the "Signing out…" bug of 2026-12-10). Sign out lives in the header's account menu (`useSignOut()`).
- **Never rely on a component unmounting to reset its state.** Pages you navigate away from stay mounted (hidden), with their `useState`. Reset pending flags in `finally`, and remount forms with a `key` when they should start empty next time (see `new-template-form.tsx`).

## Editor in code

- `/dashboard/invitations/[id]/edit` (app/(bare)) renders `InvitationEditor`. The form is generated from `invitation.schema` by `components/editor/fields.tsx`; add new field types there **and** in the backend's `template-schema.ts`.
- Edits go through the editor context: `setValue(path, value)` or `updateValue(path, prev => next)` (use the latter in async callbacks). Paths match the API's validation paths (`"events.2.venue"`), which is how server errors are shown on the right field.
- The live preview (`preview-pane.tsx`) posts the unsaved content to `POST /invitations/:id/preview` (debounced) and shows the returned page in `SandboxedPage`: a sandboxed `srcdoc` iframe, double-buffered, keeping the scroll position through the `wc:ready` / `wc:scroll` / `wc:restore-scroll` messages of the preview script the API adds.
- Autosave lives in `use-autosave.ts`: debounced, one request in flight, sends `baseUpdatedAt`.
- Photos: `uploadPhoto()` (`@/lib/api/upload`) compresses, then requests an upload URL, PUTs the file and confirms. Backend storage is `MediaService` (R2, or the local-disk driver in development). Invitation data may only reference `MediaService.allowedImagePrefixes(userId)`.
- The React compiler lint rules are on: don't read or write refs during render, don't create components during render, and keep state updaters pure.

## Publishing in code

- Public invitations live at `https://<slug>.<invite host>/` (`NEXT_PUBLIC_INVITE_HOST` / the API's `INVITE_HOST`, default: the site host without `www.`; locally `<slug>.localhost:3000`). `src/proxy.ts` rewrites that host to `app/invite-page/[slug]/route.ts`, which streams the API's `GET /public/invitations/:slug/page` with its CSP. Other paths on an invitation host are 404s, and old `/i/<slug>` links redirect. Build links with `inviteUrl()` (`@/lib/invite-url`) or the API's `url` field. Some slugs are reserved (`www`, `api`, `admin`, …).
- The API adds the title, description, Open Graph tags (image: the frontend's `/invite-og/<slug>` route handler), canonical and robots tags (`noindex` unless `allowIndex`). Link-preview text comes from the design's manifest `share` patterns (backend `fillPattern()`, mirrored by `shareText()` in `@/lib/share` for the dashboard and OG image). Placeholders must name top-level text, date, time or select fields.
- Because invitations are same-site subdomains, the API refuses state-changing requests whose `Origin` isn't `FRONTEND_URL` or `ADMIN_URL` (`sameOriginWrites`, `FORBIDDEN_ORIGIN`).
- The publish dialog (`components/editor/publish-dialog.tsx`) calls `settle()` before publishing, and `rebase(updatedAt)` after every change it makes. Anything else that modifies an invitation while the editor is open must do the same, or autosave will report a conflict.
- A PUBLISHED invitation is validated in publish mode on every save (backend `InvitationsService.update`).
- **Links taken offline by the site team** have `Invitation.disabledAt` set (reason `ADMIN`, or `ACCOUNT_SUSPENDED` when taken down with a suspension). The public routes answer 410 `INVITATION_DISABLED` (guests get the 410 page of `app/invite-page/[slug]/route.ts`, the OG image is a 404); the owner can still save, but publish and slug changes answer 409 `INVITATION_DISABLED`. Reactivating an account restores only `ACCOUNT_SUSPENDED` links. Anything new that serves an invitation to guests must check `disabledAt` too. The UI says "offline", never "disabled".

## Payments in code

- **Never trust client amounts.** `OrdersService.createCheckout` charges `effectivePrice(template)` (the usual price, or the sale price while an admin-set discount is on) and records the offer on the order. The body accepts only `templateSlug`.
- **Discounts (Phase 12):** the one pricing rule is `effectivePrice()` in the backend's `src/modules/templates/pricing.ts`; the public catalog's `price` and checkout both use it, so never compute a sale price anywhere else on the server. The website shows prices with `PriceTag` (`@/components/templates/price-tag`); the checkout panel compares the API's amount with the one the page showed and asks the customer to confirm a change.
- All Razorpay API calls go through the injectable `PaymentGateway` (`src/modules/payments/razorpay.gateway.ts`). e2e tests override it with `FakePaymentGateway` (`test/utils/test-app.ts`), so tests never call Razorpay.
- Signatures: `isValidPaymentSignature` / `isValidWebhookSignature` (`signatures.ts`). Webhooks are checked against `req.rawBody`, which needs `rawBody: true` in `NestFactory.create` (main.ts) and in the test app.
- `OrdersService.fulfil` is the **only** place an order becomes PAID. It's a single transaction with a conditional `updateMany`, so it's idempotent and safe under concurrency. Reuse it; never mark orders paid elsewhere.
- Likewise, `OrdersService.completeRefund` is the **only** place an order becomes REFUNDED (it deletes the invitation and photos). Admin refunds go through `OrdersService.refund`, which calls Razorpay with the idempotency key `wc-refund-<orderId>`; refund webhooks call `completeRefund` directly.
- Frontend: Checkout.js is loaded only on click (`@/lib/razorpay`). The checkout UI lives in `components/checkout/checkout-panel.tsx`.

## Admin in code

- Backend: `/v1/admin/*` lives in `src/modules/admin` with `@Roles('ADMIN')` on the controller and `Cache-Control: no-store` on reads. Reads are `AdminQueriesService`; anything that moves money or deletes data goes through a domain service (`OrdersService.refund`) or a dedicated one (`AdminAccountsService.deleteAccount`, which uses `AccountDeletionService`, shared with customers' self-service deletion). Record every admin change in the activity log with `AdminAuditService.record(entry, tx)` (global `AuditModule`), inside the same transaction as the change, and add its action to `AdminActionType` and to the admin app's `src/components/activity-list.tsx`. Never put secrets in `details`. Account actions (suspend, reactivate, sign out everywhere, password-reset and confirmation emails, role changes) live in `AdminAccountsService`; invitation links (list, detail, preview, take offline / put back online) in `AdminInvitationsService`.
- Designs: `AdminTemplatesService` (check, preview, create hidden, replace HTML with the compatibility guard, delete only without orders) and `TemplateAssetsService` (uploads: `PUT /admin/templates/:id/assets/:name` with the raw file as the body). After a change that the public catalog shows (catalog fields, the page, deletion, the thumbnail), the service calls `CatalogCacheService.expire()`, which POSTs to the website's `/internal/catalog-revalidate` with `CATALOG_REVALIDATE_SECRET` (same value in both); the route handler calls `revalidateTag('templates', { expire: 0 })`. Best effort: it never fails the request, and the cache expires on its own within minutes anyway.
- Catalog fields (name, description, category, tags, price, visibility, order, SEO) belong to the admin once a design exists; `syncTemplates` only syncs code-owned fields of the starter designs (HTML, schema, sample data, share text, assets, thumbnail). Don't make the seed overwrite catalog fields again.
- **The admin UI is the `Trackbud-admin` repo** (Phase 11): a Vite + React SPA served by a Cloudflare Worker that proxies `/api/*` to the API. Its own CLAUDE.md has its conventions. The website has no admin pages any more: admins get an "Admin" link to `NEXT_PUBLIC_ADMIN_URL`, and `src/proxy.ts` redirects old `/admin/...` links there (without the prefix). The API accepts writes from the admin app's origin (`ADMIN_URL`).
- Every price shown anywhere goes through `formatPrice` / `money()`: never round a price, since it must equal what's charged.

## Templates must be original

Design templates from scratch. Don't copy layouts, artwork, copy text or assets from missingpieceinvites.com or any other site. Use only properly licensed fonts and images.

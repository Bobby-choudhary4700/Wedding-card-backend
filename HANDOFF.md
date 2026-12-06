# Handoff

_Last updated: 2026-12-06. Update this file at the end of every working session._

> Copied in both repos (`Wedding-Card` and `Wedding-card-backend`), like PLAN.md. Change both copies together.

**Read in this order when you start a new chat:** this file (where things stand), then [CLAUDE.md](CLAUDE.md) (rules and conventions), then [PLAN.md](PLAN.md) (the full plan and each phase's notes).

---

## 1. Where things stand

Build phases 0 to 8 (PLAN.md §9) are **done in code, tested, and committed locally**. **Phase 9 (HTML designs managed by admins, invitations on subdomains) is done in code and tested, but not committed yet**: it's on branch `phase-9-html-templates` in both repos, as uncommitted changes. The site has not been deployed, and **nothing has been pushed to GitHub**.

What works end to end locally:
- **The public site:** home page, catalog and design pages, with SEO and legal pages.
- **Accounts:** email/password and Google sign-in.
- **Buying:** Razorpay checkout (offline in tests).
- **The editor:** live preview and photo uploads.
- **Publishing:** to `https://<slug>.<site>/` (locally `http://<slug>.localhost:3000`).
- **The admin dashboard:** revenue, orders and refunds, customers and account deletion, catalog editing, and (Phase 9) adding designs as HTML pages with their files.
- **Hardening:** error and 404 pages, structured logs, scheduled cleanup, and a Render/Vercel deployment setup.

What's blocked on the owner (not on code) is in §5.

## 2. Git state (both repos)

| | Backend (`Wedding-card-backend`) | Frontend (`Wedding-Card`) |
|---|---|---|
| Current branch | `phase-9-html-templates` (uncommitted Phase 9 work) | `phase-9-html-templates` (uncommitted Phase 9 work) |
| Latest commit | `d3acd8d` Phase 8: admin API… | `7114037` Phase 8: admin dashboard |
| `main` on GitHub | Only "Initial commit" | Only "Initial commit" |
| Pushed? | **No**, nothing | **No**, nothing |

- **Branches:** there is one branch per phase (`phase-0-setup` … `phase-8-admin`, then `phase-9-html-templates`), and each starts from the previous one.
- **Phase 9 isn't committed.** Commit it (each repo separately) once the owner asks; the backend's `templates/*/assets/thumbnail.webp` files belong in the commit.
- **Pending decision:** the owner has twice been asked "merge the phase branches into `main` and push both repos?" and hasn't answered yet. The Render Blueprint deploys from `main`, so this must happen before deploying. Don't push without an explicit yes.
- **Commits:** end them with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`, and commit each repo separately.

## 3. Local environment

**Running it:**
- **Backend:** `pnpm start:dev` serves http://localhost:4000/v1.
- **Frontend:** `pnpm dev` serves http://localhost:3000, and proxies `/api/*` to the backend.
- **Postgres:** local, database `wedding` on `localhost:5432`. The **e2e tests use this same database**, see §7.

**Backend `.env`:** the file has every variable, but these are empty:

| Empty | Effect locally |
|---|---|
| `JWT_ACCESS_SECRET` | **The API refuses to start.** Fill it with `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`, or start with it inline: `JWT_ACCESS_SECRET=<32+ chars> pnpm start:dev` |
| `SMTP_URL` | Emails and their links are printed to the API log |
| `RAZORPAY_*` | Checkout and refunds answer 503 `PAYMENTS_UNAVAILABLE` (the e2e tests use a fake gateway) |
| `R2_*` | Photo uploads and design files go to the local `./uploads` folder, the development stand-in |
| `GOOGLE_*` | No "Continue with Google" |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | `pnpm db:seed` creates no admin. Set them and re-run the seed to get one, then open `/admin` |

**Checks** (the Commands section in each repo's CLAUDE.md has the full list):
- **Backend:** `pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e`. Last run (2026-12-06): **124 unit and 109 e2e tests pass.**
- **Frontend:** `pnpm typecheck && pnpm lint && pnpm build`. Last run (2026-12-06): all pass.

## 4. Decisions already made (don't reopen without the owner)

- **Hosting:** the frontend runs on **Vercel**, the API and Postgres on **Render**, both in **Singapore**. Render uses the smallest paid plans, because free can't run migrations before deploys and free Postgres has no backups. See `render.yaml`, `vercel.json`, and backend README → "Deploying" / "Backups".
- **Legal pages:** Terms, Privacy, Cancellation & Refund, Shipping & Delivery, and Contact. They're drafted with **obvious placeholder business details** in the frontend's `src/config/legal.ts`. While `isPlaceholder: true`, they show a draft notice, are `noindex`, and stay out of the sitemap.
- **Refund policy (drafted):**
  - a full refund within 7 days if the invitation was never published,
  - and at any time for technical failures we can't fix, or for duplicate charges,
  - no change-of-mind refunds after publishing.
- **Refunds:** full only. A refund deletes the invitation and its photos, and emails the customer. It's idempotent (Razorpay key `wc-refund-<orderId>`). Refunds made in the Razorpay dashboard are picked up by webhooks.
- **Account deletion:** anonymises the user. Invitations, photos, sessions and links are deleted; orders are kept for tax records. Admins can't be deleted this way.
- **Catalog ownership:** after a design exists, its name, description, category, tags, price, visibility, order and SEO text belong to the admin. `pnpm db:seed` only syncs code-owned fields; `SEED_RESET_CATALOG=1` overrides that.
- **No toast library and no `loading.tsx`.** Every action already shows inline feedback, and every page already streams behind `<Suspense>`.
- **Designs are single HTML pages (Phase 9).** Liquid placeholders, a manifest block for the fields, files uploaded per design, JavaScript allowed. No block-based builder. Every rendered page is sandboxed (CSP `sandbox`, opaque origin, `connect-src 'none'`). The two starter designs were ported to HTML and live in the backend's `templates/`. Guide: backend `templates/README.md`.
- **Invitations live on subdomains**, `https://<slug>.<site>/` (owner's choice, e.g. `https://raj-khushi-wedding.xyz.com/`). Old `/i/<slug>` links redirect. Production needs wildcard DNS and a wildcard domain on Vercel.

## 5. Waiting on the owner

1. **Say yes or no to merging and pushing** (see §2).
2. **Razorpay:**
   - add test keys and make one test payment;
   - turn on automatic capture;
   - register the webhook with `payment.captured`, `order.paid`, `payment.failed`, `refund.created`, `refund.processed` and `refund.failed`;
   - later, switch to live keys (Razorpay activation needs the legal pages).
3. **Cloudflare R2:** create the bucket, the token and a custom domain, add the CORS rule, and try one upload.
4. **SMTP provider** for production email.
5. **Deploy**, following the backend README → "Deploying":
   - the Render Blueprint, then seed from a laptop with a temporary IP allow-list entry, then Vercel, then the webhook;
   - then the **client-IP check** in the Render logs.
6. **Legal:** real business details in `src/config/legal.ts`, a lawyer's review, then `isPlaceholder: false`.
7. **Look at both designs** on a real phone. Headless screenshots look right.
8. **For subdomain invitations:** a wildcard DNS record (`*.your-site.example`) and the wildcard domain on Vercel (needs Vercel's nameservers), plus the R2 CORS rule allowing GET from any origin (backend README → "Photo uploads").

## 6. Known issues and loose ends

| Issue | Status / notes |
|---|---|
| Starter designs as HTML | Ported from the React components by hand. Compare them with the old screenshots on a real phone; small spacing differences are likely. (The old dev-only "1 Issue" badge came from the React designs, which are gone.) |
| Editing a design's page | Plain textarea, no syntax highlighting. Fine for pasting files; a code editor could come later. |
| Invitation subdomain + `/api` | `<slug>.<site>/api/*` still reaches the API rewrite (the proxy matcher skips `/api`). Harmless: cookies are host-only on the main site, and writes from there fail the Origin check. |
| `TRUST_PROXY=2` on Render | Assumes Vercel forwards the visitor's IP on the `/api` rewrite. This isn't documented anywhere. Verify after deploying (README → "Check the client IP"). If wrong, all visitors share one rate limit. |
| Direct calls to the `onrender.com` address | They can choose the IP the rate limiter sees. Accepted for now. |
| Unknown design or category URLs | Show the not-found page with HTTP 200 + `noindex` (Cache Components streams the shell first). A hard 404 would need a check in `proxy.ts`. |
| Back/forward cache | Off on all pages, because the header's account button reads cookies. Low priority. |
| Catalog edits made straight through the API | Don't refresh the site's cache until it expires (minutes). Edit in `/admin` instead (it calls the `refreshCatalog()` Server Action). |
| Frontend tests | **None yet.** PLAN.md §10 planned component tests for the form generator and a Playwright test of browse → buy → edit → publish. Browser checks so far were ad-hoc scripts using `scripts/lib/headless-chrome.mjs`. |
| Not built (by choice) | RSVP form and list, partial refunds, role changes in the UI, self-service account deletion, a block-based design builder, version history for design pages. |

## 7. Gotchas (this machine and toolchain)

- **Windows + Git Bash:**
  - **Paths in commands:** Git Bash rewrites arguments that look like paths (`/templates` becomes `C:/Program Files/Git/templates`). Prefix with `MSYS_NO_PATHCONV=1`, or use full `http://…` URLs.
  - **Stopping servers:** `kill` doesn't stop native Node servers. Use PowerShell: `Get-NetTCPConnection -State Listen -LocalPort 3000,4000 | % { Stop-Process -Id $_.OwningProcess -Force }`.
  - **Line endings:** curl cookie jars have CRLF line endings.
- **`pnpm db:migrate` fails non-interactively** whenever Prisma wants to show a warning. Instead, write the SQL with `npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script` into `prisma/migrations/<timestamp>_<name>/migration.sql`, then run `pnpm db:deploy && pnpm db:generate`.
- **The e2e tests share the development database.** Test users use `@e2e.test` addresses and are cleaned up afterwards. Never run an unscoped destructive job (photo cleanup, deleting all of something) from a test; scope it to test users. See `MediaService.cleanUp({ userId })`.
- **Screenshots:** headless Chrome's `--window-size=390,…` lays out wider than 390 px. Use `scripts/lib/headless-chrome.mjs` with `mobile: true` for real phone emulation.
- **`pnpm add` can take about 3 minutes** here. Run it in the background.
- **Shell escaping eats backslashes** in heredocs and `node -e` scripts (regex escapes like backslash-d, or unicode escapes, come out mangled). Use the Edit/Write tools for code that contains backslashes.
- **The owner may already have `next dev` running on :3000.** A second one exits with "Another next dev server is already running". Reuse it.
- **Versions newer than your training data:** Next 16, Nest 12, Prisma 7.10.1 (pinned), Tailwind 4, pnpm 11. Read the bundled docs; see CLAUDE.md.

## 8. Suggested next steps

1. **Commit Phase 9** when the owner asks (both repos, separately).
2. **After the owner says yes:** merge `phase-9-html-templates` into `main` in both repos, and push.
3. **Add frontend tests:** a Playwright smoke test of the main path, with the Razorpay popup stubbed. The ad-hoc scripts from the Phase 5, 6 and 8 browser runs are a starting point.
4. **Help the owner through deployment** (§5) and check the client IP.
5. **Optional features**, if the owner wants them: an RSVP form and list for invitations (PLAN.md §5 "Later"), more designs (admins add them in `/admin/templates/new`; see the backend's `templates/README.md`), and partial refunds.

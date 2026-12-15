# Handoff

_Last updated: 2026-12-15. Update this file at the end of every working session._

> Copied in all three repos (`Wedding-Card`, `Wedding-card-backend` and `Trackbud-admin`), like PLAN.md. Change all copies together.

**Read in this order when you start a new chat:** this file (where things stand), then [CLAUDE.md](CLAUDE.md) (rules and conventions), then [PLAN.md](PLAN.md) (the full plan and each phase's notes).

---

## 1. Where things stand

Build phases 0 to 12 (PLAN.md §9) are **done in code, tested, and committed**; Phase 12 (admin-set discounts, 2026-12-15) is on branch `phase-12-discounts` in all three repos, **not pushed or merged yet** (waiting for the owner's yes). Phase 11 (2026-12-11) moved the admin out of the website into its own Vite + React app, `Trackbud-admin` (GitHub `WedingCard-admin`), for Cloudflare Workers; Phase 11b added My account to it. **Everything is on `main` on GitHub in all three repos** (Phase 11b merged 2026-12-12 with the owner's yes, §2). Nothing has been deployed.

What works end to end locally:
- **The public site:** home page, catalog and design pages, with SEO and legal pages.
- **Accounts:** email/password and Google sign-in.
- **Buying:** Razorpay checkout (offline in the e2e tests). Tried for real in Razorpay **test mode** on 2026-12-07: success and failure both work; refunds are refused by Razorpay (§5).
- **The editor:** live preview and photo uploads.
- **Publishing:** to `https://<slug>.<site>/` (locally `http://<slug>.localhost:3000`).
- **The admin app** (`Trackbud-admin`, http://localhost:5173 locally; inside the website at `/admin` until Phase 11): revenue, orders and refunds, customers (filters, CSV export, suspend/reactivate, sign out everywhere, password-reset and confirmation emails, role changes, deletion), catalog editing, (Phase 9) adding designs as HTML pages with their files, (10c) an activity log of every admin change, and (10d) every invitation link, which can be taken offline and put back online.
- **Hardening:** error and 404 pages, structured logs, scheduled cleanup, and a Render/Vercel deployment setup.

What's blocked on the owner (not on code) is in §5.

**Phase 10 (planned 2026-12-10; 10a and 10b done the same day, 10c and 10d on 2026-12-11).** The owner tested the site and found:
- a sign-out bug: the next user's dashboard showed "Signing out…";
- no profile or billing area for customers;
- no highlight on the current header link;
- no way for the admin to manage customers (active/suspended) or invitation links (list, enable/disable).

PLAN.md §9 "Phase 10" has the full plan in four steps, 10a → 10d, with the cause of the bug.

**10a is done:** the sign-out fix, the header highlight, the account menu and Playwright. It's on branch `phase-10a-nav-fixes` (pushed).

**10b is done:** the customer account area. On branch `phase-10b-account` in both repos (pushed):
- dashboard tabs: Invitations · Orders & receipts · Profile · Security;
- profile (name, optional phone) and email change confirmed through a link (`/confirm-email`);
- password change or first password, signed-in devices, and self-service account deletion;
- orders with totals, and printable receipts with numbers per financial year (`WC-2026-27-000001`) and the payment method;
- the Privacy Policy is updated.

**10c is done:** the admin activity log and customer management. On branch `phase-10c-admin-users` in both repos (pushed):
- an **Activity** tab: every admin change (refunds, deletions, design edits and uploads, and all the new account actions), filterable by kind, admin and target;
- the customer list: filters All · Active · Suspended · Email not confirmed · Deleted · Admins with counts, sort (newest, last seen, most spent), spending and live links per customer, CSV export;
- the customer page: suspension banner, signed-in devices, the customer's log entries, and an actions panel (suspend with a reason they're emailed, reactivate, sign out everywhere, password-reset email, resend confirmation, make/remove admin);
- suspended accounts can't sign in (the login page explains why), and every request now checks the session and role in the database (cached 30 s), so suspension, deletion and role changes apply within 30 s;
- Terms §9 and the Privacy Policy are updated.

**10d is done:** admin invitation links. On branch `phase-10d-admin-links` in both repos (pushed):
- a **Links** tab: every invitation link with filters All · Live · Draft · Offline (with counts), search (a pasted invitation URL works), a design filter, and Open / Copy link / Take offline / Put back online on each row;
- a page per link: details, the order, who took it offline and the note, a sandboxed preview of the saved content, and its log entries;
- taking a link offline needs a note for the owner, who is emailed; guests get a 410 "This invitation isn't available" page and the share picture is a 404; the owner sees a "Taken offline by the site team" notice with the note on the dashboard and in the editor, can still edit, but can't publish or change the link;
- suspending a customer can take their live links offline too (a checkbox), and reactivating puts back only those links;
- overview tiles for links (all, live, drafts, offline); "live" counts everywhere now leave out offline links;
- Terms §9 and the Privacy Policy are updated.

**10e is done:** an eye button on every password field (sign in, sign up, reset, change password, change email, delete account) shows what was typed. On branch `phase-10e-show-password` in both repos (pushed; the backend only has the doc changes). It contains every earlier phase.

**Phase 10 is complete.**

**Phase 11 is done** (2026-12-11, asked by the owner: "move the whole admin work in Trackbud-admin … vite + React … cloudflare workers and pages"). On `main` in all three repos (branch `phase-11-admin-app`, merged 2026-12-11):
- `Trackbud-admin`: every admin page, ported to Vite 8 + React 19 + React Router 7 + TanStack Query, with the website's theme and components; its own sign-in page; a Cloudflare Worker (`worker/index.ts`) serves the built files and proxies `/api/*` to the API; deploy steps in its README;
- API: `ADMIN_URL` (CORS and the Origin check) and `CatalogCacheService`, which expires the website's catalog cache after design changes (`CATALOG_REVALIDATE_SECRET`, same value on both);
- website: the admin pages are gone; the header's Admin link opens `NEXT_PUBLIC_ADMIN_URL`, and old `/admin/...` links redirect there;
- PLAN.md Phase 11 has the details and notes.

**Phase 11b is done** (2026-12-11, asked by the owner: admins couldn't change their email or password in the admin app). A **My account** page (`/account`, the admin's name in the header) changes the admin's own email (confirmed through a link to the new address) and password, using the API's existing `/users/me/*` endpoints. Customers' accounts are unchanged (the owner chose this; an admin still only sends a customer a reset email). Merged into `main` in all three repos on 2026-12-12 (branch `phase-11b-admin-account`; the API and website repos only had doc changes). The Cloudflare Worker was renamed `wedingcard-admin` at the same time, to match the repo.

**Phase 12 is done in code** (2026-12-15, asked by the owner: "implement the discount functionality on the template which is decided by admin"). The owner skipped the options question, so the recommended defaults were used: a **percentage off (1–90%) per design, optional start and end dates, applied automatically to everyone, no coupon codes**. On branch `phase-12-discounts` in all three repos (committed, not pushed):
- API: discount columns on `Template` (DB check 1–90) and the offer recorded on each `Order` (`listPriceInPaise`, `discountPercent`); one rule, `effectivePrice()` (`src/modules/templates/pricing.ts`), for both the catalog and checkout; validation in `PATCH /admin/templates/:id`; a once-a-minute job expires the website's catalog cache when an offer starts or ends;
- website: sale price, struck-through usual price and "% off" everywhere a price shows (`PriceTag`), "Offer ends …" on the design page, checkout breakdown and a guard if the price changed since the page loaded, the offer on receipts, Terms §3 and Refund Policy updated;
- admin app: a Discount section on the design page with a live "customers pay ₹X" preview, sale/scheduled state in the designs list, the discount on order pages and in the activity log.
PLAN.md Phase 12 has the details.

Next: the owner's yes to push and merge Phase 12, the owner's steps in §5 (deploy the admin app, Razorpay, R2, SMTP, deploying), then the engineering list in PLAN.md §12.

## 2. Git state (three repos)

| | Backend (`Wedding-card-backend`) | Frontend (`Wedding-Card`) | Admin app (folder `Trackbud-admin`, GitHub `WedingCard-admin` since 2026-12-12) |
|---|---|---|---|
| Current branch | `phase-12-discounts` (from `main`) | `phase-12-discounts` (from `main`) | `phase-12-discounts` (from `main`) |
| Phase 9 commit | `d8904b5` Phase 9: HTML designs managed by admins… | `822c428` Phase 9: admin design workbench… | — |
| Phase 11 commit (2026-12-11) | "Phase 11: admin app origin and catalog cache expiry" | "Phase 11: the admin moves to its own app" | "Phase 11: the admin app (Vite + React on Cloudflare Workers)" |
| `main` on GitHub | Every phase up to 11b (fast-forwarded 2026-12-11 and 2026-12-12) | Every phase up to 11b (pull request #1 for 10e, then Phases 11 and 11b fast-forwarded) | Phases 11 and 11b (fast-forwarded 2026-12-11 and 2026-12-12) |
| Pushed? | Every branch up to `phase-10e-show-password`, `phase-11-admin-app`, `phase-11b-admin-account`; **not** `phase-12-discounts` | Every branch up to `phase-10e-show-password`, `phase-11-admin-app`, `phase-11b-admin-account`; **not** `phase-12-discounts` | `phase-11-admin-app`, `phase-11b-admin-account`; **not** `phase-12-discounts` |

- **Branches:** there is one branch per phase (`phase-0-setup` … `phase-8-admin`, then `phase-9-html-templates`), and each starts from the previous one. Phase 10 continues this with one branch per step (`phase-10a-nav-fixes`, …). On GitHub: the Phase 9 branch (all earlier phases) and the newest Phase 10 branch.
- **`main`:** merged with the owner's yes (Phases 9–10 and 11 on 2026-12-11, Phase 11b on 2026-12-12, in all three repos). The Render Blueprint deploys from `main`; the admin app deploys to Cloudflare (Worker `wedingcard-admin`) from `WedingCard-admin`'s `main`. New work goes on a new branch from `main`; still don't merge or push to `main` without the owner's explicit yes for that change.
- **Commits:** end them with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`, and commit each repo separately.

## 3. Local environment

**Running it:**
- **Backend:** `pnpm start:dev` serves http://localhost:4000/v1.
- **Frontend:** `pnpm dev` serves http://localhost:3000, and proxies `/api/*` to the backend.
- **Admin app:** `pnpm dev` in `Trackbud-admin` serves http://localhost:5173 and proxies `/api/*` to the backend. Locally it shares the website's sign-in cookies (both on `localhost`). `pnpm preview` runs the real Worker on :8787 (needs `.dev.vars`).
- **Postgres:** local, database `wedding` on `localhost:5432`. The **e2e tests use this same database**, see §7.

**Backend `.env`:** the file has every variable. On the owner's machine `JWT_ACCESS_SECRET`, `ADMIN_EMAIL` / `ADMIN_PASSWORD` and Razorpay **test** keys (`rzp_test_…`) are now filled in; these are still empty:

| Empty | Effect locally |
|---|---|
| `SMTP_URL` | Emails and their links are printed to the API log |
| `R2_*` | Photo uploads and design files go to the local `./uploads` folder, the development stand-in |
| `GOOGLE_*` | No "Continue with Google" |

`ADMIN_URL` (http://localhost:5173) and `CATALOG_REVALIDATE_SECRET` are set in the backend `.env`; the website's `.env.local` has the same secret and `NEXT_PUBLIC_ADMIN_URL`. The admin app has `.env.local` and `.dev.vars` (copies of the `.example` files).

On a fresh machine: without `JWT_ACCESS_SECRET` the API refuses to start (generate one with `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`); without `RAZORPAY_*` checkout and refunds answer 503 `PAYMENTS_UNAVAILABLE`; without `ADMIN_EMAIL` / `ADMIN_PASSWORD` the seed creates no admin.

**Testing a payment locally:** in the Razorpay test window, enter any valid-looking mobile number (Razorpay rejects ones like 9999999999), choose **Netbanking**, pick a bank, then press **Success** or **Failure** on the demo bank page. Headless runs need `--disable-popup-blocking`, because the demo bank opens in a popup.

**Checks** (the Commands section in each repo's CLAUDE.md has the full list):
- **Backend:** `pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e`. Last run (2026-12-15, Phase 12): **153 unit and 156 e2e tests pass.**
- **Frontend:** `pnpm typecheck && pnpm lint && pnpm build`, then the browser tests `pnpm test:e2e` (Playwright, needs the backend and database). Last run (2026-12-15, Phase 12): all pass, **17 browser tests pass** (against `pnpm dev`, started by the test run).
- **Admin app:** `pnpm typecheck && pnpm lint && pnpm build`, then `pnpm test:e2e` (needs the API, the website and the database). Last run (2026-12-15, Phase 12): all pass, **15 browser tests pass** (the first run after starting `next dev` had two timeouts from first-time page compiles; the rerun passed, see §7).

## 4. Decisions already made (don't reopen without the owner)

- **Hosting:** the frontend runs on **Vercel**, the API and Postgres on **Render**, both in **Singapore**. Render uses the smallest paid plans, because free can't run migrations before deploys and free Postgres has no backups. See `render.yaml`, `vercel.json`, and backend README → "Deploying" / "Backups".
- **Legal pages:** Terms, Privacy, Cancellation & Refund, Shipping & Delivery, and Contact. They're drafted with **obvious placeholder business details** in the frontend's `src/config/legal.ts`. While `isPlaceholder: true`, they show a draft notice, are `noindex`, and stay out of the sitemap.
- **Refund policy (drafted):**
  - a full refund within 7 days if the invitation was never published,
  - and at any time for technical failures we can't fix, or for duplicate charges,
  - no change-of-mind refunds after publishing.
- **Refunds:** full only. A refund deletes the invitation and its photos, and emails the customer. It's idempotent (Razorpay key `wc-refund-<orderId>`). Refunds made in the Razorpay dashboard are picked up by webhooks.
- **Account deletion:** anonymises the user. Invitations, photos, sessions and links are deleted; orders are kept for tax records. Admins can't be deleted this way. Deleting an account also clears any suspension and its reason in the activity log. Since 10b customers can delete their own account (Security tab: type the email, plus the password if the account has one); it's immediate. Both paths use `AccountDeletionService`.
- **Receipts, not tax invoices,** until the business has a GSTIN. Numbers are sequential per Indian financial year (April to March, IST) and given out inside the payment transaction, so production has no gaps.
- **Catalog ownership:** after a design exists, its name, description, category, tags, price, visibility, order and SEO text belong to the admin. `pnpm db:seed` only syncs code-owned fields; `SEED_RESET_CATALOG=1` overrides that.
- **No toast library and no `loading.tsx`.** Every action already shows inline feedback, and every page already streams behind `<Suspense>`.
- **Designs are single HTML pages (Phase 9).** Liquid placeholders, a manifest block for the fields, files uploaded per design, JavaScript allowed. No block-based builder. Every rendered page is sandboxed (CSP `sandbox`, opaque origin, `connect-src 'none'`). The starter designs live in the backend's `templates/`: Royal Marigold and Sage & Linen (ported from the old React designs) and Saffron Ghat (2026-12-07, written as HTML; it covers the feature list of the owner's reference invitation with original artwork: opening temple doors, synthesised tanpura music, swipeable event cards, an embedded venue map, meet the couple, RSVP link, things to know, Instagram/live-stream links), and Starlit Mandir (2026-12-07, the owner asked for the look, components and animations of the reference invitation: the same scene sequence, palette, free Google Fonts and kinds of motion, with all-new SVG artwork and text: an aurora sky over a hilltop temple with parallax, a purple damask invitation with a kalash medallion, gold oval frames with bows for events (a photo or a coloured motif), a paper map card, an envelope that opens, a pink "meet the couple" room with a golden shrine, a photo strip, a scalloped RSVP seal, illustrated notes, a jharokha whose shutters open, a countdown in a dotted night forest, and a synthesised music-box tune that starts on the first tap). Guide: backend `templates/README.md`.
- **The admin is its own site (Phase 11):** a static Vite + React SPA on Cloudflare Workers (`Trackbud-admin`), no server rendering. The Worker proxies `/api/*` to the API so cookies stay first-party. Admins sign in on it separately from the website.
- **Discounts (Phase 12, defaults the owner can change):** a percentage off per design (1–90%), optional start and end dates in India time, automatic for everyone, no coupon codes. The price shown and the amount charged both come from `effectivePrice()`; the sale price is rounded to the nearest paisa and is never under ₹1. Orders already paid keep what they paid; a refund returns what was paid.
- **Invitations live on subdomains**, `https://<slug>.<site>/` (owner's choice, e.g. `https://raj-khushi-wedding.xyz.com/`). Old `/i/<slug>` links redirect. Production needs wildcard DNS and a wildcard domain on Vercel.

## 5. Waiting on the owner

1. ~~**Say yes or no to merging into `main`**~~ Done 2026-12-11: merged in both repos (Phases 9–10).
   - **Phase 12:** say yes or no to pushing `phase-12-discounts` (all three repos), then separately to merging it into `main`. The API's migration (`20261215090000_template_discounts`) runs on the next Render deploy. Also check the defaults (percentage, dates, no coupons) are what you want.
   - **Phase 11:** ~~push and merge `phase-11-admin-app`~~ Done 2026-12-11: on `main` in all three repos. **Set `NEXT_PUBLIC_ADMIN_URL` before the website's next deploy**, or its Admin link and the old `/admin` links have nowhere to go.
   - **Deploy the admin app** (`Trackbud-admin/README.md` → "Deploying to Cloudflare"): `pnpm exec wrangler login` then `pnpm deploy`, or connect the repo in Workers Builds; set `API_URL` (the API's public URL) and the `VITE_*` build variables; optionally a custom domain. Then set the API's `ADMIN_URL` and the website's `NEXT_PUBLIC_ADMIN_URL` to its URL, and the same new `CATALOG_REVALIDATE_SECRET` on the API and the website.
2. **Razorpay:**
   - ~~add test keys and make one test payment~~ Done 2026-12-07 with test keys: a full checkout through Razorpay test Netbanking ("Success") made the order PAID and opened the editor; "Failure" left the order unpaid with Razorpay's retry screen. **Refunds are refused by Razorpay** ("invalid request sent", even for an empty-body refund of a captured test payment), so it's an account setting, not our code: try a refund of a test payment in the Razorpay dashboard, and ask Razorpay support if that fails too;
   - turn on automatic capture;
   - register the webhook with `payment.captured`, `order.paid`, `payment.failed`, `refund.created`, `refund.processed` and `refund.failed`;
   - later, switch to live keys (Razorpay activation needs the legal pages).
3. **Cloudflare R2:** create the bucket, the token and a custom domain, add the CORS rule, and try one upload.
4. **SMTP provider** for production email.
5. **Deploy**, following the backend README → "Deploying":
   - the Render Blueprint, then seed from a laptop with a temporary IP allow-list entry, then Vercel, then the webhook;
   - then the **client-IP check** in the Render logs.
6. **Legal:** real business details in `src/config/legal.ts`, a lawyer's review, then `isPlaceholder: false`.
7. **Look at all four starter designs** on a real phone. Headless screenshots look right.
8. **For subdomain invitations:** a wildcard DNS record (`*.your-site.example`) and the wildcard domain on Vercel (needs Vercel's nameservers), plus the R2 CORS rule allowing GET from any origin (backend README → "Photo uploads").

## 6. Known issues and loose ends

| Issue | Status / notes |
|---|---|
| **"Signing out…" shown to the next user** (found 2026-12-10) | **Fixed in 10a**, with a Playwright regression test. `SignOutButton` never resets `pending`. Next 16 with Cache Components keeps visited pages alive (React `<Activity>`), so the old dashboard came back with the stale state when the next user signed in. Fix: a full page load whenever the signed-in user changes, and reset pending flags in `finally` (seven other components; list in PLAN.md Phase 10a). |
| Header has no current-section highlight; no account menu | Fixed in 10a |
| Dev-only prerender warnings | `next dev` logs "encountered uncached data during prerendering" on `/` (the home page's catalog fetch) and "encountered URL data during prerendering or a navigation" on `/templates/[slug]`, `/templates/category/[category]` and `/templates/royal-marigold/preview` (`params` awaited outside `<Suspense>`, deliberately, see CLAUDE.md). Pages work and `pnpm build` passes. Not caused by Phase 10; listed in PLAN.md §12. |
| No profile, security or receipts pages for customers | Fixed in 10b |
| Receipt numbers in the development database have gaps | Expected: the backend e2e tests share the development database and use up real numbers (`ReceiptCounter`). Production numbers have no gaps. The browser tests' fixture orders use `WC-TEST-…` numbers and don't touch the counter. |
| Payment method on a receipt can be missing | Fetched from Razorpay after payment, best effort; if that call fails the receipt says "Razorpay". There's no retry job. |
| Admin can't disable invitation links | Fixed in 10d: the Links tab takes links offline (guests get a 410 page) and puts them back; suspending can take a customer's links offline too. |
| A deleted or suspended customer's access token keeps working for up to 15 minutes | Fixed in 10c: `JwtAuthGuard` checks the session and account on every request (`SessionCheckService`, cached 30 s per API instance). With several API instances, another instance may take up to 30 s to notice. |
| `LAST_ADMIN` has no test | It can't be reached through the API (the caller is always another active admin who can't change their own role). Kept as a safety net. |
| Starter designs as HTML | Ported from the React components by hand. Compare them with the old screenshots on a real phone; small spacing differences are likely. (The old dev-only "1 Issue" badge came from the React designs, which are gone.) |
| Editing a design's page | Plain textarea, no syntax highlighting. Fine for pasting files; a code editor could come later. |
| Invitation subdomain + `/api` | `<slug>.<site>/api/*` still reaches the API rewrite (the proxy matcher skips `/api`). Harmless: cookies are host-only on the main site, and writes from there fail the Origin check. |
| `TRUST_PROXY=2` on Render | Assumes Vercel forwards the visitor's IP on the `/api` rewrite. This isn't documented anywhere. Verify after deploying (README → "Check the client IP"). If wrong, all visitors share one rate limit. |
| Direct calls to the `onrender.com` address | They can choose the IP the rate limiter sees. Accepted for now. |
| Unknown design or category URLs | Show the not-found page with HTTP 200 + `noindex` (Cache Components streams the shell first). A hard 404 would need a check in `proxy.ts`. |
| Back/forward cache | Off on all pages, because the header's account button reads cookies. Low priority. |
| Catalog edits and the website's cache | Since Phase 11 the API asks the website to expire its catalog cache after every design change (`CatalogCacheService` → `/internal/catalog-revalidate`). Best effort: if that call fails, or `CATALOG_REVALIDATE_SECRET` isn't set, changes show when the cache expires (minutes). |
| Frontend tests | Playwright since 10a: 17 browser tests in `e2e/` (sign-out regression, header highlight, account menu, phone width; since 10b the dashboard tabs, profile, password change, the delete dialog and a receipt, including the print view; since 10e the show-password button, on desktop and phone; since Phase 11 the Admin link and the `/admin` redirect). The admin tests (suspend/reactivate, taking a link offline) moved to `Trackbud-admin/e2e` (14 tests, with My account since 11b). Still missing: browse → buy → edit → publish, and component tests for the form generator. |
| Discount timing on the website | The catalog cache can show an offer up to about a minute late or early (the `discount-windows` job runs once a minute). Checkout always charges by the server's clock, and the checkout panel asks the customer to confirm a changed amount before Razorpay opens. |
| Not built (by choice) | Coupon codes, discounts on all designs at once, fixed-amount discounts (Phase 12 chose a percentage per design), RSVP form and list, partial refunds, a block-based design builder, version history for design pages, guest page-view counts. (Role changes and self-service deletion were added in Phase 10.) |

## 7. Gotchas (this machine and toolchain)

- **Windows + Git Bash:**
  - **Paths in commands:** Git Bash rewrites arguments that look like paths (`/templates` becomes `C:/Program Files/Git/templates`). Prefix with `MSYS_NO_PATHCONV=1`, or use full `http://…` URLs.
  - **Stopping servers:** `kill` doesn't stop native Node servers. Use PowerShell: `Get-NetTCPConnection -State Listen -LocalPort 3000,4000 | % { Stop-Process -Id $_.OwningProcess -Force }`.
  - **Line endings:** curl cookie jars have CRLF line endings.
- **`pnpm db:migrate` fails non-interactively** whenever Prisma wants to show a warning. Instead, write the SQL with `npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script` into `prisma/migrations/<timestamp>_<name>/migration.sql`, then run `pnpm db:deploy && pnpm db:generate`.
- **The e2e tests share the development database.** Test users use `@e2e.test` addresses and are cleaned up afterwards. Never run an unscoped destructive job (photo cleanup, deleting all of something) from a test; scope it to test users. See `MediaService.cleanUp({ userId })`. **A test that deletes an account must remove the anonymised row by id** afterwards (and its log entries): its email becomes `deleted-<id>@deleted.invalid`, so the `@e2e.test` cleanup can't find it (see `admin-users.e2e-spec.ts`). Running a backend e2e suite also deletes every `@e2e.test` account, including ones you made by hand for a visual check.
- **Screenshots:** headless Chrome's `--window-size=390,…` lays out wider than 390 px. Use `scripts/lib/headless-chrome.mjs` with `mobile: true` for real phone emulation.
- **`pnpm add` can take about 3 minutes** here. Run it in the background.
- **Shell escaping eats backslashes** in heredocs and `node -e` scripts (regex escapes like backslash-d, or unicode escapes, come out mangled). Use the Edit/Write tools for code that contains backslashes.
- **The dev server is slow on this drive.** Each page compiles on its first visit, sometimes for over a minute (Next warns about a "slow filesystem"). For browser tests, use `pnpm build && pnpm start` and then `pnpm test:e2e` (it reuses the running servers).
- **Don't `git stash` under a running `next dev`.** Files disappearing and coming back left its module graph stale: a signed-in `/dashboard` answered 404 until the dev server was restarted.
- **A `nest start --watch` can stay alive without serving.** If its app crashes (for example while the Prisma client is being regenerated), the watcher waits for a file change and nothing listens on :4000. Check with `curl http://localhost:4000/v1/health`; touch a source file or start a fresh `pnpm start:dev`. Stop the backend before `pnpm db:generate` to avoid this.
- **Stopping a background `pnpm start` leaves the server running.** Stopping the shell that ran `pnpm start` / `pnpm start:dev` can leave the `node … next start` (or `dist/main`) child listening. Find it with `Get-NetTCPConnection -LocalPort 3000 -State Listen` and check its command line and start time before stopping it, so you only stop your own.
- **Stopping a background `pnpm start:dev` leaves the `nest start --watch` parent running too**, not just `dist/main`. An orphaned watcher restarts its own copy of the API and fights the new one (502s from the proxies, a restart loop with exit code 0xC0000142). Check for other `nest start --watch` processes (command line and start time) and stop the stale one.
- **Don't run the website's and the admin app's browser tests at the same time:** both delete every `@e2e.test` account when they finish.
- **Switching branches under a running `nest start --watch`** can leave TypeScript's watcher reporting "Cannot find module" for a file that disappeared and came back (seen 2026-12-11 with `catalog-cache.service.ts`). It then keeps serving the old build and ignores later changes. Restart `pnpm start:dev` (stopping the old watcher and its `dist/main` child).
- **A website running `next dev` compiles `/internal/catalog-revalidate` on its first call**, which can take longer than the API's 3-second timeout ("Could not ask the website to refresh its catalog … timeout" in the API log). The first design change after starting it may not show on the website at once; later ones do. Production builds don't have this.
- **Run browser tests with nothing else going on.** On 2026-12-11 the API restarted while backend checks ran alongside a website run (`ECONNREFUSED` in the site log), and once the site's `/api` proxy got an `ECONNRESET` from the API; both show up as "Something went wrong on our side" in a test. If a failure shows that message, look for `Failed to proxy` in the site's output and rerun before debugging.
- **The owner may already have `next dev` running on :3000.** A second one exits with "Another next dev server is already running". Reuse it.
- **Versions newer than your training data:** Next 16, Nest 12, Prisma 7.10.1 (pinned), Tailwind 4, pnpm 11. Read the bundled docs; see CLAUDE.md.

## 8. Suggested next steps

1. ~~**Build Phase 10, one step at a time, in order**~~ **Done** (PLAN.md §9). Each step gets its own branch from the previous one (`phase-10a-nav-fixes`, `phase-10b-account`, `phase-10c-admin-users`, `phase-10d-admin-links`), passes both repos' checks, and is shown to the owner before the next starts.
   - ~~**10a — bug fixes and navigation**~~ **Done 2026-12-10** (branch `phase-10a-nav-fixes`): full page load whenever the signed-in user changes, pending flags reset, header highlight and account menu, Playwright with the sign-out regression test, CLAUDE.md "Auth in code" updated. Branch 10b from it.
   - ~~**10b — customer account area**~~ **Done 2026-12-10** (branch `phase-10b-account`, pushed): profile, email/password change, signed-in devices, self-service deletion, orders and printable receipts, Privacy Policy. Notes in PLAN.md Phase 10b.
   - ~~**10c — admin customer management**~~ **Done 2026-12-11** (branch `phase-10c-admin-users`, pushed): activity log, session check in the auth guard, suspend/reactivate, sign out everywhere, password-reset and confirmation emails, role changes, customer filters and sort, CSV export, overview tiles, Terms and Privacy. Notes in PLAN.md Phase 10c. Branch 10d from it.
   - ~~**10d — admin links**~~ **Done 2026-12-11** (branch `phase-10d-admin-links`, pushed): the Links tab and link pages, take offline / put back online with an emailed note, the guest 410 page, the owner's notice, "take their links offline too" when suspending (reactivation restores only those), overview tiles, Terms and Privacy. Notes in PLAN.md Phase 10d.
   - ~~**10e — show-password button**~~ **Done 2026-12-11** (branch `phase-10e-show-password`, pushed): an eye icon on every password field (`PasswordInput`).
   - The "Decisions taken" list at the end of Phase 10 can be changed by the owner before each step is built. Re-read it first.
2. ~~**Merge into `main`** in both repos, and push `main`~~ Done 2026-12-11.
3. **Extend the frontend tests** (set up in 10a): a Playwright smoke test of browse → buy → edit → publish, with the Razorpay popup stubbed.
4. **Help the owner through deployment** (§5) and check the client IP.
5. **Optional features**, if the owner wants them: an RSVP form and list for invitations (PLAN.md §5 "Later"), more designs (admins add them in the admin app at `/templates/new`; see the backend's `templates/README.md`), partial refunds.

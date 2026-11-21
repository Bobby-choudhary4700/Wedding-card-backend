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

## Project layout

```
src/
  main.ts                 bootstrap (reads PORT)
  app.module.ts           root module
  app.setup.ts            global HTTP setup: /v1 versioning, Zod validation, error format, CORS
  config/env.schema.ts    every env var, validated at startup
  common/filters/         the error-format filter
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

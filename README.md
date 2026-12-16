# BrewOps — café & small-restaurant platform

Orders, POS, GST billing, pickup tracking, online ordering and live stock for cafés in India, built as a multi-tenant SaaS.

- **Plan:** [docs/PROJECT_PLAN.md](docs/PROJECT_PLAN.md)
- **Tasks:** [docs/TASKS.md](docs/TASKS.md)
- **Test cases:** [docs/TEST_CASES.md](docs/TEST_CASES.md)

## Repository layout

```
apps/
  api/          NestJS API (Prisma 7 + PostgreSQL, Redis)
  web/          Next.js — public website, online menu & ordering, order tracker
  dashboard/    Next.js — admin panel, POS, kitchen display, pickup board (PWA)
packages/
  shared/       Pure TypeScript shared by everything: money (paise), IST/financial-year time, permission catalog
  ui/           Shared React components + Tailwind design tokens
  config/       Shared tsconfig presets
e2e/            Playwright end-to-end tests
docker/         Local infrastructure init scripts
docs/           Plan, tasks, test cases
```

## Prerequisites

- Node.js 22+ (24 recommended)
- pnpm 12 (`corepack enable` picks up the version from `package.json`)
- Docker Desktop

## Set up (about 10 minutes)

```powershell
pnpm install
Copy-Item .env.example .env
pnpm infra:up
pnpm db:migrate
pnpm db:seed
pnpm dev
```

`pnpm infra:up` starts PostgreSQL on **port 5433** (so it never clashes with a locally installed PostgreSQL on 5432), Redis on 6379 and Mailpit (dev email inbox) on <http://localhost:8025>.

| What                      | URL                                        |
| ------------------------- | ------------------------------------------ |
| Website                   | <http://localhost:3000>                    |
| Dashboard                 | <http://localhost:3001>                    |
| API                       | <http://localhost:4000/api/v1/health>      |
| API docs (Swagger)        | <http://localhost:4000/api/docs>           |
| Demo café dashboard       | <http://demo.localhost:3001>               |
| Platform admin            | <http://admin.localhost:3001>              |
| Test emails (Mailpit)     | <http://localhost:8025>                    |
| Demo café through the API | <http://demo.localhost:3001/api/v1/tenant> |

Seeded local accounts are defined in `.env` (`SEED_*`): a platform super admin (sign in at `admin.localhost:3001`) and the owner of the **Demo Café** (sign in at `demo.localhost:3001`). Invitation and password-reset emails land in Mailpit.

## Everyday commands

| Command                                | Does                                                                                  |
| -------------------------------------- | ------------------------------------------------------------------------------------- |
| `pnpm dev`                             | Run API, website and dashboard with hot reload                                        |
| `pnpm lint` / `pnpm typecheck`         | Lint / type-check every package                                                       |
| `pnpm test`                            | Unit tests (no database needed)                                                       |
| `pnpm test:integration`                | API tests against a real database (`brewops_test`)                                    |
| `pnpm build` then `pnpm test:e2e`      | Browser end-to-end tests (Playwright starts the apps)                                 |
| `pnpm db:migrate`                      | Create/apply a migration after editing `apps/api/prisma/schema.prisma`                |
| `pnpm db:seed`                         | Sync plans + permission catalog, create platform admin and demo café (safe to repeat) |
| `pnpm --filter @brewops/api db:studio` | Browse the database                                                                   |
| `pnpm format`                          | Format everything with Prettier                                                       |

First run of `pnpm test:e2e` needs a browser: `pnpm exec playwright install chromium`.

## How café data is kept separate

Every café is a **tenant**. Its data is protected twice:

1. **Application layer:** the Prisma client extension in `apps/api/src/modules/prisma/` adds `tenant_id = <current café>` to every query on café tables, and refuses to run if no café is known.
2. **Database layer:** PostgreSQL Row-Level Security policies (migration `*_rls_and_app_role`). The API connects as `brewops_app`, which is not the table owner, so even raw SQL only sees the current café.

The café comes from the **hostname** (`{slug}.yourapp.com`, `demo.localhost` in development), never from an id sent by the browser. The website and dashboard call the API on their own origin (`/api/...`): Caddy routes it in production and a Next.js rewrite does in development. Outside production, the `X-Tenant: <slug>` header can be used on `localhost` for curl/Swagger.

Rules when writing code:

- Use `prisma.db` for queries and `prisma.transaction(async (tx) => …)` for interactive transactions (never `db.$transaction(async …)` directly).
- Write café-scoped rows with scalar ids (`tenantId`, `outletId`), not `tenant: { connect }`.
- Await Prisma queries inside the request flow; they are lazy and run when awaited.

### Adding a café-scoped table

1. Add the model with a `tenantId` column to `schema.prisma`.
2. Add the model name to `apps/api/src/modules/prisma/tenant-models.ts`.
3. Create the migration, then add `ENABLE ROW LEVEL SECURITY` + the `tenant_isolation` policy for the new table in it (copy the pattern from `*_rls_and_app_role`).
4. Add it to the isolation tests in `apps/api/test/tenancy.int-spec.ts`.

### Adding a permission

1. Add it to `PERMISSIONS` in `packages/shared/src/permissions.ts` (`module.action`, scope, label, description, plan feature).
2. Add it to the role templates that should get it.
3. Protect the route with `@RequirePermissions('module.action')`.
4. The API syncs the catalog into the database when it starts (and `pnpm db:seed` does too); the café Owner gets new permissions automatically.

## Signing in and permissions

- **Two levels.** Café staff sign in on their café's address; platform staff on `admin.`. A token from one address never works on another.
- **Password sign-in** gives a 15-minute access token (kept in memory by the dashboard) and a refresh token in an `httpOnly`, `Secure`, `SameSite=Strict` cookie. Refresh tokens change on every use; replaying an old one signs that session out everywhere.
- **POS PIN sign-in** only works on a browser registered under _POS devices_, and that session stays in the device's outlet. 5 wrong PINs lock the PIN for 15 minutes (a manager can unlock).
- **Permissions** = the user's roles for the current outlet (`X-Outlet-Id`) plus their all-outlet roles, limited to the café's plan. They're cached in Redis; any role, plan or catalog change takes effect on the next request.
- **Every route declares who may call it** (`@Public`, `@Authenticated`, `@RequirePermissions`, `@Access`); a unit test fails if one doesn't.
- People can only hand out permissions they hold themselves, and every café keeps at least one active Owner.

## Conventions

- **Money** is always integer **paise** (`packages/shared/src/money.ts`); never floats.
- **Time** is stored in UTC and shown in IST; business days and financial years use IST (`packages/shared/src/time.ts`).
- Commits follow [Conventional Commits](https://www.conventionalcommits.org/) (`feat(pos): …`), checked by a git hook; staged files are formatted and linted before each commit.
- Never commit `.env` files or secrets.

## Phase 0 notes

- MinIO (local S3) is not in `docker-compose.yml`: its Docker Hub image is no longer published. An S3-compatible replacement is added with menu image uploads (task P2-03).
- Dependency majors newer than the ones used here (TypeScript 7, NestJS 12, Prisma 8 RC) were deliberately not adopted yet.

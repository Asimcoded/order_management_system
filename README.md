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
tools/          Payment simulator for development and tests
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

`pnpm infra:up` starts PostgreSQL on **port 5433** (so it never clashes with a locally installed PostgreSQL on 5432), Redis on 6379, Mailpit (dev email inbox) on <http://localhost:8025> and SeaweedFS (S3-compatible storage for menu photos) on port 9000. Integration tests need all of them running.

| What                      | URL                                        |
| ------------------------- | ------------------------------------------ |
| Website                   | <http://localhost:3000>                    |
| Dashboard                 | <http://localhost:3001>                    |
| API                       | <http://localhost:4000/api/v1/health>      |
| API docs (Swagger)        | <http://localhost:4000/api/docs>           |
| Demo café dashboard       | <http://demo.localhost:3001>               |
| Platform admin            | <http://admin.localhost:3001>              |
| Demo café’s online menu   | <http://demo.localhost:3000/main>          |
| Payment simulator         | <http://localhost:4010>                    |
| Test emails and SMS       | <http://localhost:8025>                    |
| Demo café through the API | <http://demo.localhost:3001/api/v1/tenant> |

Seeded local accounts are defined in `.env` (`SEED_*`): a platform super admin (sign in at `admin.localhost:3001`) and the owner of the **Demo Café** (sign in at `demo.localhost:3001`), which also gets a small sample menu and tables T1–T6. Invitation and password-reset emails land in Mailpit.

## Everyday commands

| Command                                | Does                                                                                  |
| -------------------------------------- | ------------------------------------------------------------------------------------- |
| `pnpm dev`                             | Run API, website and dashboard with hot reload                                        |
| `pnpm lint` / `pnpm typecheck`         | Lint / type-check every package                                                       |
| `pnpm test`                            | Unit tests (no database needed)                                                       |
| `pnpm test:integration`                | API tests against real databases (`brewops_test`, `_w2`, `_w3`: one per worker)       |
| `pnpm payments:simulate`               | Stand-in for Razorpay, so online payments work without an account                     |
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
4. `apps/api/test/rls-coverage.int-spec.ts` fails if any table with a `tenant_id` column lacks the policy, or if the model list and the tables disagree.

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

## Menu, photos and tables

- **Prices** are integer paise. Sizes add to the item price; add-ons add their own price; an outlet can have its own item price. `POST /menu/quote` checks and prices order lines against the live menu (size required, add-on limits, sold out, time windows in IST).
- **Public menu** (`/api/v1/public/outlets/{outlet}/menu` on the café's address) is cached in Redis and never includes cost, tax class or other internal fields. Every menu change bumps a version number, so the next read is fresh.
- **Photos** go from the browser straight to S3 storage with a signed URL that only accepts that file name, type and size (max 5 MB). The API then checks the bytes really are a JPG/PNG/WebP and stores two WebP sizes (400 px thumbnail, 1200 px large) under `menu/`. Without `MEDIA_PUBLIC_URL` the API serves them at `/api/v1/media/…`.
- **Production storage:** set `S3_*` for AWS S3 (Mumbai) or Cloudflare R2, allow `PUT` from the café domains in the bucket's CORS rules, and add a lifecycle rule deleting `uploads/` after 1 day (abandoned uploads). Put a CDN in front and set `MEDIA_PUBLIC_URL`.
- **Tables** get random 8-character codes; their QR codes link to `{café website}/{outlet}/t/{code}` (`WEB_URL_TEMPLATE`). _Tables & QR_ prints an A4 sheet; _New code_ retires a printed code.

## Counter, kitchen and bills

- **Set up a register:** _POS devices_ → register the counter's browser. Staff then sign in there with their PIN (_PIN pad_) and open a shift with the cash in the drawer. Payments are only taken on a register with an open shift.
- **POS** (`/pos`): tap items (size and add-ons in a pop-up), takeaway or a table, customer name/phone (with consent), notes, hold/recall, discount (a manager's PIN above the role's limit), then cash (keypad, quick amounts, change), UPI, card, split, or pay later for dine-in. Prices and GST are always worked out again by the API; the cart uses the same engine (`packages/shared/src/billing.ts`).
- **Kitchen** (`/kitchen`) and **Orders** (`/orders`) update live over Socket.IO. Orders → an order: settle, cancel (invoice kept as cancelled), refund (credit note), reprint (marked DUPLICATE).
- **Bills:** a Tax Invoice, Bill of Supply (composition) or plain Bill, from the outlet's GST registration, numbered without gaps per outlet and financial year. Issued invoices can't be changed, even in the database.
- **Offline:** if the network drops, the register keeps taking cash with its own bill series and sends the bills when it's back (each exactly once). Keep the POS tab open: a reload needs the network.
- **Printing:** _Printer_ on the POS. Browser printing works with any printer; for silent thermal printing with a cash drawer, install [QZ Tray](https://qz.io) on the counter PC and choose it there.
- **Pickup:** every order gets a code such as `A7K3`; the receipt prints it with a QR.
  - Customers follow their order at `/track/A7K3` on the café's website (locally `http://demo.localhost:3000/track`), or by scanning the QR. No sign-in, no personal data.
  - **TV board** (`/board`): sign in once on the TV's browser, open _Pickup board (TV)_ and press _Full screen_. It shows codes only.
  - **Handover** (`/pickup`): scan the QR with a USB scanner or the camera, or type the code, check the items, _Hand over_. A code works once; an order that isn't ready needs the "Hand over early" permission.
- **Shifts** (`/shifts`): expected vs counted cash and totals per payment method for each shift.

## Online ordering and payments

**Try it on your computer** (no Razorpay or SMS account): run `pnpm payments:simulate` next to `pnpm dev`, then open <http://demo.localhost:3000/main>. `pnpm db:seed` connects the demo café to the simulator. "Pay (simulated)" stands for the customer's bank; UPI QRs and payment links are paid on <http://localhost:4010>. SMS codes appear in Mailpit.

- **Pickup** (`/{outlet}` on the café's website): paid online first. An unpaid order stays hidden from the kitchen and is cancelled after 15 minutes.
- **Table** (`/{outlet}/t/{code}`, from the table's QR): pay now or at the counter.
- **At the café:** new orders chime on the POS and Orders until someone accepts or rejects them. Rejecting refunds the customer. _Outlets & GST_ switches ordering on, sets the hours and can accept automatically.
- **At the counter:** _UPI QR_ and _Payment link_ appear in the payment window once Razorpay is connected.
- **Customers** sign in with an SMS code, or order as a guest. Under _Account_ they reorder, download their data or delete it (bills stay, without their name and number).

**How payments stay right**

- Each café connects its own Razorpay account (_Online payments_). Secrets are encrypted with `SECRETS_ENCRYPTION_KEYS` and never shown again. To rotate, put a new key first, then save each café's settings again.
- Webhooks, the customer's browser and a job every minute all report payments to one place (`OrdersService.recordOnlinePayment`), which locks the order and counts each payment once.
- Money that isn't needed (paid twice, or after the order was cancelled) is refunded automatically and the order is marked "Check" for a manager. A different amount is only marked, never accepted.
- Refunds that Razorpay refuses are tried again for about 20 hours, then the order is marked.
- Background jobs run on BullMQ inside the API. The database is the record, so emptying Redis loses no work.

## Inventory and live stock

Under _Stock_ in the dashboard (café plans with the inventory feature). The demo café comes with ingredients and recipes.

1. **Ingredients:** what you buy, in weight, volume or pieces, with a level to be warned at.
2. **Recipes:** what a portion uses. A size only lists what is different; an add-on adds something or takes the place of something (oat milk instead of milk). Shows the cost of a portion.
3. **Stock count:** enter what is on the shelf. Until an ingredient is counted or received at an outlet, it never stops a sale.

From then on every order takes its ingredients, and a cancelled order puts them back.

- **Sold out by itself:** items, sizes and add-ons that can't be made go off the POS and the website, and come back with the next delivery. Switching an item on in the menu anyway wins until it is restocked.
- **Low stock:** a message on screen and one email per ingredient, until it is restocked.
- **Buying:** _Purchasing_ for purchase orders (receive all or part), or _Stock in_ for a quick buy. Both update the average cost.
- **Usage report:** what recipes say was used against what counts found.

**How it stays right:** every change is a row in `stock_movements`, which the app can't edit or delete; `stock_levels` is the running total. Always go through `StockService.apply` inside your transaction and call `announce` after it. A nightly job compares the two. Sold-out is worked out on each read (`StockAvailabilityService`), never stored.

## Café website

Each café's address (http://demo.localhost:3000) opens its own landing page. Staff who can edit settings change it under _Website_ in the dashboard, with a live preview: colours, headline font, photos, story, featured items, guest quotes, links, search texts and policies.

- **Nothing is required.** The address, hours and FSSAI number come from _Outlets & GST_, and featured items from the menu. Empty parts aren't shown.
- **Pictures** are resized on upload (480, 960 and 1920 px WebP, and a JPEG for link previews). Files that are no longer used are deleted on publish.
- **Policies** (`/privacy`, `/terms`, `/refunds`) appear once they are written. The starting texts are not legal advice.
- **For search engines:** titles, share image, `sitemap.xml`, `robots.txt` and schema.org `Restaurant` data, all per café.

**In the code:** `packages/shared/src/site.ts` holds the content model, `apps/web/src/components/landing.tsx` the template (used by the page and the preview). Server pages read the café from the hostname through `apps/web/src/lib/site.ts`. The fonts are downloaded from Google when the website is built, so the build needs internet access; visitors never contact Google for them.

## Notes

- Local S3 storage is SeaweedFS (`docker/seaweedfs/s3.json` holds the local-only keys): the MinIO image is no longer published on Docker Hub.
- Dependency majors newer than the ones used here (TypeScript 7, NestJS 12, Prisma 8 RC) were deliberately not adopted yet.

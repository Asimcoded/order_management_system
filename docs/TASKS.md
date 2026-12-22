# Task Breakdown — Café Platform (BrewOps)

> Source of truth for *what* to build: [PROJECT_PLAN.md](PROJECT_PLAN.md). Test cases referenced below (`TC-…`) are in [TEST_CASES.md](TEST_CASES.md).
> Last updated: 2026-12-14

## How to use this file

- Each task has an ID (`P3-08`), a checkbox, what to build, **Done when** (acceptance), and the **Tests** that must pass.
- Work top to bottom inside a phase; `Needs:` lists hard dependencies across phases.
- Tick the box only when the task meets the **Definition of Done** below.

### Definition of Done (every task)

1. Code merged to `main` through a pull request with CI green (lint, typecheck, unit, integration, build).
2. Listed test cases written and passing; new API endpoints covered by the tenant-isolation suite (`TC-TEN-05`).
3. Every new endpoint has a `@RequirePermissions(...)` (or is explicitly marked public) and appears in Swagger.
4. Money is integer paise; times stored in UTC, shown in IST.
5. Sensitive actions write to the audit log.
6. Deployed to staging/local Docker and checked by hand once.

### Overview

| Stage | Phases | Target |
|-------|--------|--------|
| A — Build to pilot | P0 Foundation · P1 Auth + RBAC · P2 Menu · P3 POS + Orders + GST billing · P4 Tracker · **G Go-live** | ~8 weeks |
| B — Finish v1 with pilot | P5 Online ordering · P6 Inventory + stock · P7 Landing site · P8 Reports + polish | ~14–15 weeks total |
| C — Open to more cafés | P9 Onboarding · P10 SaaS billing + platform · P11 Marketing site | ~18–20 weeks total |
| D — Delivery | P12 Own delivery · P13 Third-party / aggregators | after Stage C or alongside |

---

## Phase 0 — Foundation (1 week) — ✅ done 2026-12-14

> Notes: MinIO left out of the local stack (image no longer on Docker Hub) — S3 storage arrives with P2-03.
> Prisma lives in `apps/api/prisma/` (not a root `prisma/` folder). CI workflow is written and passes locally
> step by step; it runs on GitHub once the repository is pushed. The frontends call the API on their own
> origin (`/api`), proxied by Next.js in development and by Caddy in production.

- [x] **P0-01 Repository & monorepo** — `git init`, Turborepo + pnpm workspaces: `apps/web`, `apps/dashboard`, `apps/api`, `packages/shared`, `packages/ui`, `packages/config`, `prisma/`.
  Done when: `pnpm install && pnpm build` succeeds from a clean clone.
- [x] **P0-02 Code quality tooling** — strict TypeScript, ESLint, Prettier, Husky + lint-staged, commitlint (conventional commits), `.editorconfig`, `.gitignore` (incl. `.env*`).
  Done when: a commit with a lint error is blocked locally and in CI.
- [x] **P0-03 Local Docker stack** — `docker-compose.yml`: PostgreSQL 16, Redis 7, Mailpit (catches dev emails), MinIO (local S3).
  Done when: `docker compose up -d` gives healthy services; `.env.example` documents every variable.
- [x] **P0-04 NestJS skeleton** — config module with Zod-validated env (fail fast on missing vars), pino logging with request IDs, `/api/v1` versioning, global validation pipe, error filter (no stack traces to clients), `/health` (DB + Redis), Swagger at `/api/docs`, Helmet, CORS allow-list.
  Tests: TC-DEP-01, TC-SEC-08.
- [x] **P0-05 Prisma schema v1** — `tenants`, `outlets` (incl. GSTIN, registration type, FSSAI, state code, prices_include_tax, invoice_prefix), `users`, `permissions`, `roles`, `role_permissions`, `user_roles`, `plans`, `plan_features`, `tax_classes`, `audit_logs`. UUID v7 ids, `created_at/updated_at`, soft delete where needed.
  Done when: `prisma migrate dev` runs clean on an empty DB.
- [x] **P0-06 Request context & tenant resolver** — AsyncLocalStorage context holding `tenantId`, `outletId`, `userId`; tenant resolved from hostname (`{slug}.yourapp.com`, `localhost` → header `X-Tenant` in dev) and cross-checked with the JWT.
  Tests: TC-TEN-01, TC-TEN-02.
- [x] **P0-07 Prisma tenant scoping** — client extension that injects `tenant_id` into every read/write on tenant tables; throws if no tenant in context (except platform routes).
  Tests: TC-TEN-03.
- [x] **P0-08 PostgreSQL Row-Level Security** — RLS policies on every tenant table, `SET LOCAL app.tenant_id` in each request transaction, separate DB role for the app (not table owner, so RLS applies).
  Tests: TC-TEN-04.
- [x] **P0-09 Shared money & time utilities** — paise arithmetic, `formatINR` (`en-IN`), IST helpers, financial-year helper (`2026-04-01 IST → "26-27"`).
  Tests: TC-GST-12, TC-INV-04.
- [x] **P0-10 Frontend skeletons** — `web` and `dashboard` Next.js apps, Tailwind, shadcn/ui, shared theme in `packages/ui`, TanStack Query, API client generated from Swagger (or typed with shared Zod schemas), PWA manifest for dashboard.
- [x] **P0-11 Test harness** — Vitest for shared/frontend, Jest/Vitest + Supertest for API against a real Postgres (Testcontainers or CI service), test factories (tenant, outlet, user with role), Playwright project with a seeded demo café.
- [x] **P0-12 CI pipeline** — GitHub Actions: install (cached) → lint → typecheck → unit → integration (Postgres + Redis services) → build → Playwright smoke. Required for merging.
- [x] **P0-13 Seed script** — plans (incl. internal "All features"), permission catalog, platform super admin (password from env), demo café with outlet, tax class 5%, café role templates.
- [x] **P0-14 Error tracking** — Sentry in api/web/dashboard, enabled only when `SENTRY_DSN` is set, PII scrubbing on.
- [x] **P0-15 Developer README** — prerequisites, setup in < 15 minutes, common commands, how to add a permission, how to add a migration.

---

## Phase 1 — Auth + two-level RBAC (2 weeks) — ✅ done 2026-12-16

> Notes: permission-cache invalidation uses per-café and global **version counters in the Redis cache key**
> instead of pub/sub (same effect: the next request on any API instance uses fresh permissions).
> `@PlatformOnly()` is covered by `@RequirePermissions('platform.*')` / `@Access({ platform })`, which only
> work on the admin host. Added permissions `devices.manage` (register POS tablets) and `platform.users.manage`
> (platform team). Opening hours: one period per day in the UI (the API accepts up to three).
> Refresh tokens are serialised across browser tabs with a Web Lock, because each one works only once.

- [x] **P1-01 Permission catalog in code** — `packages/shared/permissions.ts`: typed keys (`orders.cancel`), module, scope (`PLATFORM`/`TENANT`), default label/description; café role templates (Owner, Admin, Manager, Cashier, Barista/Kitchen, Store Keeper).
- [x] **P1-02 Catalog sync** — on deploy/boot: upsert system permissions, mark removed ones inactive (never delete), keep admin-edited labels.
  Tests: TC-RBAC-14.
- [x] **P1-03 Password auth** — argon2id, login, 15-min JWT access token, rotating refresh token in httpOnly+Secure+SameSite cookie, refresh-token reuse detection (revoke family), logout, logout-all-devices.
  Tests: TC-AUTH-01…07.
- [x] **P1-04 POS PIN login** — 4–6 digit PIN per user, only on a registered outlet device, lock after 5 wrong tries, quick user switch on the POS.
  Tests: TC-AUTH-08, TC-AUTH-09.
- [x] **P1-05 Rate limiting** — Redis throttler on login, PIN, OTP, password reset; generic error messages (no user enumeration).
  Tests: TC-AUTH-10, TC-SEC-03.
- [x] **P1-06 Password reset & staff invite** — email link with single-use expiring token; invited staff set their own password.
  Tests: TC-AUTH-11.
- [x] **P1-07 Effective permissions resolver** — union of the user's roles for the current outlet (outlet-scoped + all-outlet roles) ∩ café plan features; cached `perms:{userId}:{outletId}` in Redis; invalidated on role/permission/user-role/plan change via pub/sub.
  Tests: TC-RBAC-01…05.
- [x] **P1-08 Guards & decorators** — `@RequirePermissions()`, `@PlanFeature()`, `@PlatformOnly()`, `@Public()`; a CI check that fails if any route lacks one of them.
  Tests: TC-RBAC-06, TC-SEC-07.
- [x] **P1-09 Roles API** — CRUD, set permissions, system-role protection (Owner / Platform Super Admin can't be deleted, renamed or stripped), **no privilege escalation** (can only grant permissions you hold), platform permissions never assignable to café roles.
  Tests: TC-RBAC-07…11.
- [x] **P1-10 Users API** — CRUD, assign roles per outlet, set/reset PIN, deactivate (kills sessions), last-owner protection.
  Tests: TC-RBAC-12, TC-RBAC-13.
- [x] **P1-11 Outlets & café settings API** — outlet CRUD; GST settings (GSTIN with format + checksum validation, registration type, FSSAI no., prices include GST, invoice prefix, service-charge toggle), opening hours.
  Tests: TC-GST-13, TC-GST-14.
- [x] **P1-12 Platform API** — create café (tenant + first outlet + owner user + role templates in one transaction), suspend/reactivate café, plans & plan features, edit permission labels, custom permissions.
  Tests: TC-SAAS-01, TC-SAAS-02.
- [x] **P1-13 Audit log** — interceptor/service recording who, what, before/after, IP, user agent for: role/permission changes, user changes, refunds, discounts, voids, stock adjustments, settings, logins. Read API with filters.
  Tests: TC-RBAC-15.
- [x] **P1-14 Dashboard auth UI** — login, PIN pad, silent refresh, outlet switcher, session-expired handling, `<Can permission>` component, permission-aware navigation.
- [x] **P1-15 Access-control screens** — Roles list, role editor (permissions grouped by module, "select all in module", only plan-allowed permissions shown), Users list & editor (roles per outlet, PIN, deactivate), Audit log viewer.
  Tests: TC-E2E-01.
- [x] **P1-16 Platform admin screens** — cafés list/create/suspend, plans, permission catalog.
- [x] **P1-17 Outlet settings screen** — GST, FSSAI, invoice prefix (live preview of the invoice number, max 16 chars), hours.

---

## Phase 2 — Menu (1 week) — ✅ done 2026-12-17

> Notes:
> - Public menu is `GET /public/outlets/:outlet/menu` with the café taken from the hostname, like every
>   other café route (instead of a `:tenant` path segment). Also `GET /public/outlets` and
>   `GET /public/tables/:code` (where a table QR leads).
> - “Delete” always archives items, categories and add-on groups (orders arrive in Phase 3; order items
>   keep their own name/price snapshot either way). Archived items can be restored.
> - `is_veg` is a `diet_type` (VEG / EGG / NON_VEG) to cover the FSSAI egg mark.
> - Sold out: an outlet's own switch wins; switching an item for every outlet resets the outlet switches.
>   Changing prices, cost, tax class, size or add-on prices needs “Manage pricing”.
> - `menu_item.availability_changed` is published to Redis (`rt:outlet:{id}:stock`); the Socket.IO
>   gateway (P3-05) relays it to screens. TC-MENU-05's POS check therefore completes in Phase 3.
> - TC-MENU-02/05/06 are checked through `POST /menu/quote`, the order-line check orders will use.
> - Local S3 is SeaweedFS (the MinIO image is no longer published). Browser → storage uploads use
>   signed URLs that cover the file name, type and size; the API then re-checks the picture with sharp.
> - The table QR page on the website (`/{outlet}/t/{code}`) is built with table ordering (P5-07).

Needs: P1.

- [x] **P2-01 Menu schema** — `categories`, `menu_items` (tax_class_id, is_veg, tags, channels), `item_variants`, `modifier_groups` (min/max), `modifiers`, `menu_item_modifier_groups`, `outlet_menu_overrides`, `tables`.
- [x] **P2-02 Menu API** — CRUD with sort order, archive instead of delete when referenced by past orders.
  Tests: TC-MENU-01…03.
- [x] **P2-03 Image upload** — presigned upload to R2/S3, server-side resize to WebP (thumbnail + large), type/size limits.
  Tests: TC-MENU-04, TC-SEC-09.
- [x] **P2-04 Availability** — instant sold-out toggle, time-window schedules (breakfast menu), per-outlet price/availability overrides, `menu_item.availability_changed` socket event.
  Tests: TC-MENU-05, TC-MENU-06.
- [x] **P2-05 Public menu API** — `GET /public/:tenant/:outlet/menu`, cached in Redis, invalidated on change, excludes cost/internal fields.
  Tests: TC-MENU-07.
- [x] **P2-06 Menu management UI** — category drag-sort, item form (variants, modifiers, veg mark, tax class, image), bulk availability.
- [x] **P2-07 Tables & table QR** — tables per outlet, printable PDF sheet of QR codes linking to `/{outlet}/t/{table}`.

---

## Phase 3 — POS + Orders + Cash + GST billing (2.5 weeks) — built 2026-12-17 (P3-12, P3-14 partly open)

> Notes:
> - **Live updates:** each API instance relays Redis pub/sub (`rt:{room}`) to its own Socket.IO clients
>   instead of using `@socket.io/redis-adapter`; missed events are replayed from a Redis stream
>   (`rts:{room}`, last ~1,000 / 24 h). Socket path `/api/socket.io/`; the dashboard's dev proxy has a
>   rule for it (long-polling in dev; Caddy proxies WebSockets in production).
> - **Counter orders are accepted automatically** (PLACED → ACCEPTED by the system, in the history).
>   Extra transition **READY → PREPARING** ("recall" on the kitchen display).
> - **Registers:** a PIN session carries its device (`did` in the token). Taking a payment needs a
>   register with an open shift; a dashboard session can only place pay-later dine-in orders.
>   Cash in/out is a manager permission (`pos.cash_in_out`) in the role templates.
> - **Discount limits per role** (`roles.max_discount_bp`, editable in the role editor): cashier 10%,
>   manager 25%, Owner none. Above the limit a manager types their PIN on the POS (`order.discount_approved`).
> - **Kitchen display** reads `GET /orders/kitchen` (needs only `kitchen.view`), so kitchen staff don't
>   need the full order list.
> - **Invoice numbers** `PREFIX/26-27/000001` (≤ 16 characters, so the outlet prefix is ≤ 3); credit
>   notes `PREFIX/26-27/C00001`. Allocated inside the paying transaction (rollback returns the number).
>   A database trigger blocks changes to issued invoices, their lines and credit notes.
> - **Offline bills** use the register's series `{prefix}{device code}/{2627}/{00001}` (device codes
>   T1…T9, then U1…). The server stores what the register charged and flags any difference
>   (`sync_conflict`, shown under Orders → "Offline bills to check") instead of refusing the bill.
>   Offline bills older than 2 hours are stored as completed.
> - **Printing:** browser print (80 mm HTML) everywhere; optional raw ESC/POS through QZ Tray with
>   drawer kick on cash. Raw mode prints "Rs." (most thermal printers have no ₹ glyph); the browser
>   receipt prints ₹. QZ Tray needs a signing certificate before the pilot, or it asks on every print.
> - **Open items:**
>   - P3-12: TC-HW-01…04 need the pilot's printer and drawer. There is no credit-note print layout
>     yet. The pickup code and QR on the receipt come with the tracker (Phase 4).
>   - P3-14: TC-OFF-06 — the queue survives a reload (IndexedDB), but a POS reloaded while offline
>     can't open or sign in until the network is back (no service worker yet).
>   - `payments` rows can't be updated (`REVOKE UPDATE`); revisit when online payments arrive (Phase 5).

Needs: P2.

- [x] **P3-01 Orders & billing schema** — `orders`, `order_items` (name/price/tax snapshot), `order_item_modifiers`, `order_status_history`, `payments`, `shifts`, `shift_cash_movements`, `invoice_series`, `invoices`, `invoice_lines`, `credit_notes`, `pos_devices`.
- [x] **P3-02 Pricing & GST engine (shared, pure functions)** — line totals with variants/modifiers, discounts applied before tax, GST-inclusive reverse calculation, CGST/SGST split per line, IGST support, optional service charge (+GST), round-off to the rupee, composition/unregistered output (no tax lines). Used identically by POS, web and API.
  Tests: TC-GST-01…12.
- [x] **P3-03 Order state machine** — allowed transitions only (§7.1), permission per transition, history row, socket event, side-effect hooks (stock, print, notify).
  Tests: TC-ORD-05…08.
- [x] **P3-04 Orders API** — create with `Idempotency-Key`, **server-side re-pricing** (ignore client prices), list/filter/search, detail, transition, cancel with reason.
  Tests: TC-ORD-01…04, TC-ORD-09.
- [x] **P3-05 Real-time gateway** — Socket.IO with JWT auth, rooms per outlet (§3), Redis adapter, reconnect + missed-event catch-up (fetch since last event id).
  Tests: TC-ORD-10, TC-PERF-03.
- [x] **P3-06 Shifts & cash drawer** — open shift with opening cash, cash in/out with reason, close with counted cash, expected vs counted, shift report; one open shift per device.
  Tests: TC-SHIFT-01…04.
- [x] **P3-07 Cash & split payments** — tendered/change, split across methods, pay-later for dine-in settled at end.
  Tests: TC-PAY-01, TC-PAY-02.
- [x] **P3-08 Invoice service** — creates invoice when order is paid/settled; doc type from outlet registration (Tax Invoice / Bill of Supply / plain bill); **gap-free number per outlet per financial year** under row lock; immutable after issue; B2B buyer GSTIN capture & validation; cancel (keeps number) and credit notes with own series.
  Tests: TC-INV-01…09.
- [x] **P3-09 Discounts & manager override** — percent/flat, max discount per role, manager PIN override, audited.
  Tests: TC-ORD-11, TC-ORD-12.
- [x] **P3-10 POS UI** — touch grid by category, search, item modal (variants/modifiers), cart, notes, hold/recall, customer name/phone (with consent), dine-in table / takeaway, payment screen (cash keypad with quick-amount buttons, split), large touch targets.
  Tests: TC-E2E-02.
- [x] **P3-11 Kitchen Display** — tickets by status with timers, bump to next stage, new-ticket sound, colour by waiting time, recall bumped ticket.
- [ ] **P3-12 Printing** — QZ Tray (or local print agent) integration; 80 mm receipt template per doc type (café legal name, address, GSTIN, FSSAI, invoice no./date, SAC 996331, items, taxable value, CGST/SGST, discount, round-off, total, payment method, pickup code + QR); KOT template; cash-drawer kick on cash only; reprint marked "DUPLICATE".
  Tests: TC-HW-01…04, TC-INV-10.
- [x] **P3-13 Live order board (dashboard)** — all channels, filters, status counts, timers.
- [ ] **P3-14 Offline cash orders (POS)** — IndexedDB queue, client-generated order UUIDs, **per-device offline invoice series** (e.g. `MG1T1/2627/00012`) so offline bills are valid and never collide with server numbers, local receipt printing, sync with idempotent replay, conflict report. *(Moved earlier from Phase 8 because the pilot runs on one server.)*
  Tests: TC-OFF-01…06.

---

## Phase 4 — Order tracker (1 week) — ✅ done 2026-12-22

Needs: P3.

- [x] **P4-01 Pickup codes** — 4-char code from an unambiguous alphabet (no 0/O/1/I/L), unique per outlet per business day, collision retry.
  Tests: TC-TRK-01, TC-TRK-02.
- [x] **P4-02 Signed QR token** — HMAC(order id, code, outlet, expiry) with a rotating key list; QR printed on receipt and shown on tracker page.
  Tests: TC-TRK-03, TC-TRK-04.
- [x] **P4-03 Public tracker page** — `/track/[code]` with live socket updates, progress steps, "Ready" sound/vibration, **no personal data**, rate-limited lookups.
  Tests: TC-TRK-05, TC-TRK-06, TC-SEC-04.
- [x] **P4-04 Pickup TV board** — Preparing / Ready columns, codes only, auto-remove after collection, full-screen kiosk mode, auto-reconnect.
  Tests: TC-TRK-07.
- [x] **P4-05 Verify & handover** — scan (USB scanner or camera) or type code → shows order items → confirm handover → `COMPLETED`; blocks double collection, wrong outlet, not-ready orders.
  Tests: TC-TRK-08…11, TC-E2E-03.

> **Notes (2026-12-22)**
>
> - Codes are unique per **café** and day (stricter than per outlet), so `/track/A7K3` always means one order and a wrong outlet can be named at the counter. The code is a column on `orders`, not a separate `pickup_codes` table; who collected it and when is in the order history.
> - A code always has a digit, so it never spells a word. Codes and QR tokens work for 24 hours.
> - Handing over an order that isn't ready needs the new permission `tracker.override_ready` (Owner automatically, Admin and Manager in new cafés). **Cafés created earlier:** tick it for Admin/Manager under _Roles & permissions_.
> - Orders for a table are served there, so they are not on the TV board and their receipt has no code.
> - Bills made offline have no pickup code on the receipt (the server gives it when the bill syncs).
> - TC-TRK-07 runs with a shorter network drop than 30 s. Still to do on the pilot's hardware: TC-HW-02 (phone + USB scanner on a printed QR), TC-HW-05, TC-HW-07 (TV for 12 hours), and the camera scanner on a real device.
> - SMS "order ready" comes with P5-10.

---

## Stage G — Pilot go-live (0.5 week)

Needs: P0–P4 done, all Stage A test cases green.

**Server & infrastructure**
- [ ] **G-01 Provision server** — AWS Lightsail Mumbai, 2 vCPU / 4 GB / 80 GB, Ubuntu LTS, static IP.
- [ ] **G-02 Harden server** — SSH keys only, no root login, UFW (80/443, SSH from allowed IPs), fail2ban, unattended security upgrades, time sync, swap.
  Tests: TC-DEP-06, TC-DEP-07.
- [ ] **G-03 Domain & Cloudflare** — DNS, `*.yourapp.com` wildcard, proxy on, SSL mode Full (strict).
- [ ] **G-04 Production compose** — `docker-compose.prod.yml` (Caddy with Cloudflare DNS challenge for wildcard cert, web, dashboard, api, worker, postgres, redis), resource limits, restart policies, health checks, log rotation, server-only `.env`.
  Tests: TC-DEP-02, TC-DEP-03.
- [ ] **G-05 CI/CD deploy** — on `main`: tests → build images → push to GHCR → SSH deploy → migrations → `compose up -d` → automatic smoke test → keep previous tag for rollback; manual approval step for production.
  Tests: TC-DEP-04, TC-DEP-05.
- [ ] **G-06 Backups** — WAL-G/pgBackRest continuous WAL + nightly base backup to R2/S3, retention 30 daily / 12 monthly / yearly kept, encryption, weekly Lightsail snapshot.
  Tests: TC-DEP-08, TC-DEP-09.
- [ ] **G-07 Monitoring & alerts** — uptime checks (api, web, dashboard, a café subdomain) every minute, Sentry alerts, disk/CPU/RAM alerts, backup-failure alert, all to phone.
  Tests: TC-DEP-10.

**Third-party accounts (start in week 1 — they take days)**
- [ ] **G-08 MSG91 + TRAI DLT** — entity, sender ID and templates (OTP, order ready) approved. *(Needed by P5, start now.)*
- [ ] **G-09 Pilot café Razorpay KYC** — café's own account approved in test and live mode. *(Needed by P5.)*
- [ ] **G-10 Pilot café GST details** — legal name, GSTIN, registration type (regular / composition), FSSAI no., whether menu prices include GST — confirmed by their CA.

**Legal**
- [ ] **G-11 Policies** — privacy policy and terms (DPDP-compliant consent text), customer-facing consent wording on POS/website, data-processing terms with the café.

**Pilot café setup**
- [ ] **G-12 Onboard café** — create tenant + outlet with GST settings, enter menu, roles & staff with PINs, tables + QR sheet, invoice prefix agreed.
- [ ] **G-13 Hardware** — install and test receipt printer, KOT printer/kitchen tablet, scanner, cash drawer, TV board, POS tablet; register POS devices.
  Tests: TC-HW-01…07.
- [ ] **G-14 Training** — 1-hour session per role, one-page cheat sheets (cashier, kitchen, manager), "what to do if internet/server is down" card.
- [ ] **G-15 CA sign-off** — the café's CA checks sample Tax Invoice / Bill of Supply and a credit note.
  Tests: TC-UAT-05.
- [ ] **G-16 Go-live run** — dry run during a quiet hour, then live; paper fallback ready for the first 3 days; developer on call during opening hours for week 1; daily check of shift reconciliation and invoice series.
  Tests: TC-UAT-01…08.

---

## Phase 5 — Online ordering + payments (2 weeks)

Needs: P4, G-08, G-09.

- [x] **P5-01 Customer auth** — phone OTP via MSG91 (DLT template), guest checkout, consent capture (service vs marketing), rate-limited.
  Tests: TC-AUTH-12, TC-AUTH-13.
  Note: Codes live in Redis for 5 minutes; 3 per phone per 15 minutes, plus limits per address and per café.
- [x] **P5-02 Café gateway settings** — `tenant_payment_configs` with AES-256-GCM encrypted secrets (key from env), settings screen to connect Razorpay keys, "test connection", test/live mode, secrets never returned by the API.
  Tests: TC-PAY-10, TC-SEC-05.
- [x] **P5-03 PaymentProvider + Razorpay** — create order, verify checkout signature, fetch payment, refund; provider-agnostic interface.
  Tests: TC-PAY-03.
  Note: Built against Razorpay’s documentation and tested with `tools/payment-simulator.cjs`, which plays Razorpay. Not yet tried with a real Razorpay account.
- [x] **P5-04 Webhooks** — `/webhooks/razorpay/:tenantId`, signature check with that café's secret, store raw event, idempotent processing, amount/currency check.
  Tests: TC-PAY-04…08.
  Note: Stored without the payer’s phone, email and UPI id.
- [x] **P5-05 Payment jobs** — auto-cancel `PENDING_PAYMENT` after 15 min, reconciliation job for payments captured but not marked (and late payments on cancelled orders → auto-refund + alert).
  Tests: TC-PAY-09.
- [x] **P5-06 Customer ordering web** — SSR menu, search/filters (veg), item modal, persistent cart, checkout, Razorpay Checkout, confirmation → tracker; closed-hours and sold-out handling.
  Tests: TC-E2E-04, TC-WEB-04.
  Note: The menu loads in the browser for now; server rendering, for search engines and speed, comes with the landing site (Phase 7).
- [x] **P5-07 Table QR ordering** — dine-in order tagged with table; pay now online or pay at counter.
  Tests: TC-E2E-05.
- [x] **P5-08 Online payment at POS** — Razorpay dynamic UPI QR on POS/customer display, POS waits for socket confirmation, payment link by SMS as fallback.
  Tests: TC-PAY-11.
  Note: The POS also asks Razorpay every 5 seconds, so it works when a webhook is late. No separate customer display yet.
- [x] **P5-09 Refunds** — full/partial via gateway or cash, requires `orders.refund`, creates credit note, audited.
  Tests: TC-PAY-12, TC-INV-07.
- [x] **P5-10 Notifications** — BullMQ jobs with retries: order confirmed, order ready (SMS/WhatsApp/email), templates per café name, failure logging.
  Tests: TC-NOT-01, TC-NOT-02.
  Note: SMS only. The MSG91 call is written from memory because its documentation didn’t load: check it with the real account. WhatsApp and email aren’t built.
- [x] **P5-11 Accept/reject online orders** — POS alert sound, auto-accept setting, reject with reason → auto refund.
  Tests: TC-ORD-13.
  Note: New permission “Accept online orders”: existing cafés tick it for their roles (the owner has it).
- [x] **P5-12 Customer account** — order history, reorder, data export/delete request.

**Before cafés use it for real**

- [ ] **P5-13 Try real Razorpay test keys** — connect them under _Online payments_, add the webhook, then pay, refund, show a UPI QR and send a payment link.
  Tests: TC-PAY-03…12 by hand.
- [ ] **P5-14 Try real SMS** — MSG91 key and the four approved templates in the server's `.env`; check each message arrives, and that the link in "order confirmed" is allowed.

---

## Phase 6 — Inventory + live stock (2 weeks)

Needs: P3.

- [x] **P6-01 Inventory schema** — `ingredients`, `units`, `recipe_lines`, `stock_levels` (with `version`), `stock_movements`, `suppliers`, `purchase_orders`, `po_lines`, `stock_counts`.
- [x] **P6-02 Units & conversions** — kg↔g, l↔ml, pcs; recipes and purchases in different units.
  Tests: TC-STK-01.
- [x] **P6-03 Ingredients & recipes UI** — recipes per item, variant and modifier (Large latte uses more milk; oat-milk modifier swaps milk).
  Note: An add-on can also take the place of an ingredient: oat milk uses as much as that size would have used of milk.
- [x] **P6-04 Auto deduction** — on `PLACED`, inside the order transaction, rows locked; reversal on cancel; movements reference the order.
  Tests: TC-STK-02…05.
  Note: Orders waiting for an online payment take nothing until they are paid. Stock may go below zero: a sale is never refused because the records are behind. Refunds after the order is done don’t put anything back.
- [x] **P6-05 Low-stock alerts** — per-ingredient reorder level, socket + notification, de-duplicated until restocked.
  Tests: TC-STK-06.
  Note: On screen and by email to everyone with “Stock alerts”.
- [x] **P6-06 Auto-86** — mark menu items unavailable when an ingredient can't cover one portion, restore on restock, manual override wins.
  Tests: TC-STK-07, TC-STK-08.
  Note: Only for ingredients that have been counted or received at that outlet. Sizes and add-ons sell out on their own too. Website and table orders must fit the stock as a whole; the counter only needs one portion.
- [x] **P6-07 Suppliers & purchase orders** — create PO, send (PDF/WhatsApp), receive fully/partially → stock in, weighted-average cost update.
  Tests: TC-STK-09.
  Note: Print / save as PDF, or open the order in WhatsApp. No email to suppliers.
- [x] **P6-08 Wastage & stock counts** — wastage with reason, physical count → adjustment movements, variance report; requires `inventory.adjust_stock`, audited.
  Tests: TC-STK-10.
  Note: The first count of an ingredient is its opening stock.
- [x] **P6-09 Outlet transfers** — out at source, in at destination, in-transit state.
  Tests: TC-STK-11.
- [x] **P6-10 Live stock dashboard** — levels with OK/low/out colours, today's usage, real-time updates.
- [x] **P6-11 Ledger consistency job** — nightly: `stock_levels` = sum of `stock_movements`; alert on mismatch.
  Tests: TC-STK-12.
  Note: At 5:30 am. A wrong level is also set right from the history.

---

## Phase 7 — Café landing website (1 week, can run in parallel)

- [x] **P7-01 Site content model** — per café: hero, about, featured items (linked to menu), gallery, testimonials, hours, map, contact, social links, theme colours, fonts.
  Note: Address, hours and FSSAI number come from the outlets; what a café leaves empty is left out or filled from its menu. Three headline fonts to choose from. The map loads only when a visitor opens it.
- [x] **P7-02 Themeable template** — modern, aesthetic, mobile-first, subtle animations, light/dark, FSSAI number in footer, "Order online" CTA.
  Note: Without a main photo, the menu is shown there as a price board. The theme also applies to the menu, checkout and tracker. A brand colour that is hard to read is darkened by itself.
- [x] **P7-03 Content editor** — dashboard screen with live preview and image uploads.
  Note: Changes go live with Publish. Two people editing at once can’t overwrite each other.
- [x] **P7-04 SEO** — per-café metadata, Open Graph images, sitemap, robots, JSON-LD `Restaurant` schema.
  Tests: TC-WEB-02.
  Note: The menu page is now in the HTML from the server, so search engines can read it.
- [x] **P7-05 Performance & accessibility** — optimised images, Lighthouse ≥ 90 (performance, accessibility, SEO) on mobile.
  Tests: TC-WEB-01, TC-WEB-03.
  Note: Measured on a local production build: performance 99–100, accessibility 96–100, SEO 100. Measure again on the real server.
- [ ] **P7-06 Pilot café content** — real photos, copy and brand colours.
  Note: waiting for the café’s photos, texts and policies (docs/THINGS_TO_GATHER.md). Enter them under Website in the dashboard.

---

## Phase 8 — Reports + polish (1.5 weeks)

- [ ] **P8-01 Sales dashboard** — today/week/month, by channel, payment method, hourly heat-map, comparisons.
- [ ] **P8-02 Item & category sales** — quantity, revenue, top/bottom sellers.
- [ ] **P8-03 Shift & cash reports** — per cashier, differences highlighted.
- [ ] **P8-04 Stock reports** — consumption, wastage, theoretical vs actual variance, purchase history.
- [ ] **P8-05 GST reports** — sales register, GSTR-1 ready (B2B, B2C small by rate, HSN/SAC summary, credit notes, document summary incl. cancelled), GSTR-3B summary, CMP-08 quarterly for composition outlets; by financial year/month.
  Tests: TC-RPT-01…05.
- [ ] **P8-06 Exports** — CSV / Excel / PDF generated in background jobs, download link by email.
  Tests: TC-RPT-06.
- [ ] **P8-07 DPDP tooling** — customer data export & deletion (invoices anonymised, not deleted), consent records.
  Tests: TC-SEC-10.
- [ ] **P8-08 Offline hardening** — longer outages, many queued orders, sync conflict screen for managers.
  Tests: TC-OFF-07.
- [ ] **P8-09 Security review** — OWASP Top 10 checklist, dependency audit, secret scan, headers, rate limits, run the full TC-SEC suite.
- [ ] **P8-10 Load test** — k6 scenarios from TC-PERF; fix anything over budget.
- [ ] **P8-11 Pilot feedback fixes** — POS speed, layout and wording changes collected during the pilot.

---

## Phase 9 — Self-service onboarding (1 week) · Stage C

Needs: pilot success criteria met (PROJECT_PLAN §10).

- [ ] **P9-01 Sign-up** — business name, owner phone/email verification, subdomain availability check, reserved names blocked.
  Tests: TC-SAAS-03, TC-SAAS-04.
- [ ] **P9-02 Setup wizard** — outlet, GST settings, tax class, invoice prefix, menu, staff, payment gateway, printer test.
- [ ] **P9-03 Menu import** — CSV/Excel template with validation report.
  Tests: TC-SAAS-05.
- [ ] **P9-04 Free trial** — trial plan with end date, reminders, read-only mode after expiry (data kept).
  Tests: TC-SAAS-06.

## Phase 10 — SaaS billing + platform (2–3 weeks)

- [ ] **P10-01 Subscriptions** — Razorpay Subscriptions on **your** merchant account, plans monthly/yearly, GST invoice from your business to the café.
  Tests: TC-SAAS-07.
- [ ] **P10-02 Plan limits** — outlets, users, orders/month enforced with clear upgrade messages.
  Tests: TC-SAAS-08.
- [ ] **P10-03 Dunning & suspension** — retry failed payments, grace period, suspend (staff can still export data), reactivate on payment.
  Tests: TC-SAAS-09.
- [ ] **P10-04 Platform dashboard** — cafés, plans, MRR, active outlets, orders/day, error rates, last backup status.
- [ ] **P10-05 Support impersonation** — time-limited, reason required, visible in café's audit log, read-only by default.
  Tests: TC-RBAC-16.
- [ ] **P10-06 Custom domains** — café adds domain, DNS verification, Caddy on-demand TLS with an "ask" endpoint that only allows verified domains.
  Tests: TC-SAAS-10.

## Phase 11 — SaaS marketing site (1 week)

- [ ] **P11-01** Product site: features, pricing, FAQs, demo booking, sign-up CTA, legal pages, SEO, analytics (privacy-friendly).

---

## Phase 12 — Own delivery (2 weeks) · Stage D

- [ ] **P12-01 Enable `DELIVERY`** — feature flag + plan feature, states `OUT_FOR_DELIVERY`, `DELIVERED` after `READY`.
  Tests: TC-DEL-01.
- [ ] **P12-02 Addresses & zones** — customer addresses with map pin, delivery radius or pincodes, minimum order, delivery fee (GST applied on fee).
  Tests: TC-DEL-02, TC-DEL-03.
- [ ] **P12-03 Rider role & app** — PWA: assigned orders, picked up, delivered, cash-on-delivery collection tied to rider shift.
  Tests: TC-DEL-04.
- [ ] **P12-04 Delivery handover** — customer shows code/QR (reuses tracker), tracker shows delivery status.
  Tests: TC-DEL-05.

## Phase 13 — Third-party delivery & aggregators (1–2 weeks, optional)

- [ ] **P13-01 Delivery partner API** — book a rider (Shadowfax / Porter / Borzo — pick one), status webhooks.
- [ ] **P13-02 Swiggy/Zomato orders** — via an integration partner (e.g. UrbanPiper): orders land in the same order list, KDS and stock deduction; menu/availability sync.
  Tests: TC-DEL-06.

---

## Ongoing (every phase)

- [ ] Keep `PROJECT_PLAN.md`, this file and Swagger docs current.
- [ ] Weekly: dependency updates, check backup + restore-drill status, review Sentry.
- [ ] Monthly: restore drill (TC-DEP-09), access review of platform admins.
- [ ] Every 1 April: confirm new financial-year invoice series started for every outlet (TC-INV-04).

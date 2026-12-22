# Café / Coffee Shop / Small Restaurant Platform — Project Plan

> Working name: **BrewOps** (rename anytime)
> Status: Planning · Last updated: 2026-12-14 · Tasks: [TASKS.md](TASKS.md) · Tests: [TEST_CASES.md](TEST_CASES.md)

---

## 1. What we are building

One platform with 8 modules, all sharing one backend and one database:

| # | Module | Who uses it | Where |
|---|--------|-------------|-------|
| 1 | Landing website (modern, aesthetic) | Public / customers | `www.` (SEO, SSR) |
| 2 | Order Management System (OMS) | Manager, kitchen, cashier | Admin panel + Kitchen Display |
| 3 | Inventory Management | Manager, store keeper | Admin panel |
| 4 | Online Menu Management | Manager | Admin panel |
| 5 | Online Ordering | Customers | Website / QR at table |
| 6 | Reception / POS order taking (Cash + Online) | Cashier | POS screen (tablet/desktop) |
| 7 | Order Tracker with Code / QR pickup | Customers + counter staff | Tracker page + TV board + scanner |
| 8 | Live Stock Management | Manager, kitchen | Real-time dashboard + alerts |
| + | Role-Based Access Control (RBAC) | Super admin | Admin panel → Users & Roles |

### ✅ Decision (2026-12-14): SaaS-ready, launch with one pilot café

We are building a **SaaS product for many cafés**, but go live first with **one pilot café** before opening it to others.

**Built now (cheap now, very expensive to retrofit):**
- Every business row carries `tenant_id`, every outlet row carries `outlet_id`
- Tenant data isolation: Prisma tenant scoping **plus** PostgreSQL Row-Level Security as a second safety net
- Tenant resolved from the hostname (`{slug}.yourapp.com`), so the pilot already runs on the same routing real customers will
- **Two-level RBAC**: Platform (you) and Café (each business) — see §5
- **Per-café payment gateway keys**: money goes straight to the café's own Razorpay/Stripe account
- Plan / feature-flag table (pilot simply gets every feature)

**Deferred until after the pilot (§10, Phase 10):**
- Self sign-up + onboarding wizard (pilot café is onboarded manually by the platform admin)
- Subscription billing for cafés
- Custom domains (pilot can use a subdomain, or a CNAME set up by hand)
- Full platform dashboard, support impersonation, SaaS marketing website

---

## 2. Tech stack

| Layer | Choice | Why |
|-------|--------|-----|
| Language | **TypeScript** everywhere | One language front + back, shared types for orders/permissions |
| Monorepo | **Turborepo + pnpm workspaces** | Share types, UI kit, validation schemas between apps |
| Landing + Online ordering + Tracker | **Next.js 15 (App Router)** | SSR/SEO for landing & menu, fast mobile pages |
| Admin panel + POS + Kitchen Display | **Next.js (same app, separate route group)** or **React + Vite** | Rich SPA; PWA-installable on tablets |
| UI | **Tailwind CSS + shadcn/ui + Framer Motion** | Modern aesthetic look, fast to build, animations on landing |
| Client state / data | **TanStack Query + Zustand** | Server-cache + local POS cart state |
| Forms & validation | **React Hook Form + Zod** (Zod schemas shared with backend) | One source of truth for validation |
| Backend API | **NestJS (Node.js)** | Modules, Guards (perfect for RBAC), DI, WebSockets, testable |
| ORM | **Prisma** | Type-safe DB access, migrations |
| Database | **PostgreSQL 16** | Transactions (critical for stock + payments), JSONB, row locking |
| Cache / PubSub / Queues | **Redis** + **BullMQ** | Permission cache, real-time fan-out, background jobs (emails, print, low-stock alerts) |
| Real-time | **Socket.IO** (NestJS gateway, Redis adapter) | Live orders, kitchen screen, tracker, live stock |
| Auth | **JWT access token (15 min) + rotating refresh token (httpOnly cookie)**; argon2 password hashing; optional OTP login for customers | Stateless API, secure sessions |
| Payments | **Razorpay** (UPI, UPI dynamic QR, cards, netbanking, payment links) — behind a `PaymentProvider` interface so **Cashfree / PhonePe PG** can be added later | Strongest UPI support in India; online orders + online payment at POS |
| Money & tax | Amounts stored as **integer paise** (no floats); one GST engine in `packages/shared` used by POS, web and API | Bills always match to the paisa |
| File storage | **S3-compatible** (AWS S3 Mumbai / Cloudflare R2) + CDN | Menu images, logos |
| Notifications | Email (Resend/SES), SMS via **MSG91** (DLT-registered templates), WhatsApp via MSG91 / Gupshup | OTP, order confirmation, "your order is ready" |
| QR | `qrcode` (generate), `html5-qrcode` / USB scanner (scan) | Pickup codes, table QR menus |
| Printing | ESC/POS thermal printers via **QZ Tray** or a small local print agent | Receipts + KOT (kitchen order tickets) |
| Testing | Vitest/Jest (unit), Supertest (API), Playwright (E2E) | |
| DevOps | Docker Compose (local **and** production), GitHub Actions CI/CD, **one server in India** (AWS Lightsail Mumbai) behind Caddy + Cloudflare — see §8.6 | Cheapest reliable start; moves to managed AWS later without code changes |
| Monitoring | Sentry (errors), pino logs, uptime monitor | |

---

## 3. High-level architecture

```mermaid
flowchart LR
  subgraph Clients
    LP[Landing Website<br/>Next.js SSR]
    OO[Online Ordering<br/>+ Table QR menu]
    TR[Order Tracker page<br/>/track/CODE]
    POS[Reception POS<br/>tablet / desktop]
    KDS[Kitchen Display]
    TV[Pickup TV Board<br/>Preparing / Ready]
    AD[Admin Panel<br/>menu, inventory, users, roles, reports]
  end

  subgraph Backend["NestJS API (stateless, horizontally scalable)"]
    GW[REST API /api/v1]
    WS[Socket.IO Gateway]
    AUTH[Auth + RBAC Guard]
    MODS[Modules: Orders, Menu, Inventory,<br/>Payments, Tracker, Users/Roles, Reports]
    JOBS[BullMQ Workers<br/>notifications, print, alerts, reports]
  end

  PG[(PostgreSQL)]
  RD[(Redis<br/>cache, pub/sub, queues)]
  S3[(S3 / R2<br/>images)]
  PAY[Payment Gateway<br/>Razorpay / Stripe]
  NOTIF[Email / SMS / WhatsApp]
  PRN[Thermal printers<br/>via local print agent]

  LP & OO & TR & POS & KDS & TV & AD --> GW
  OO & TR & POS & KDS & TV & AD <--> WS
  GW --> AUTH --> MODS
  MODS --> PG
  MODS --> RD
  WS <--> RD
  MODS --> JOBS --> NOTIF
  JOBS --> PRN
  MODS --> S3
  MODS <--> PAY
  PAY -- webhook --> GW
```

**Style:** a *modular monolith* — one NestJS deployable split into clean domain modules. It is far simpler to build and run than microservices, and any module (e.g. Payments) can be extracted later if it ever needs to be.

### Real-time channels (Socket.IO rooms)

| Room | Who joins | Events |
|------|-----------|--------|
| `outlet:{id}:orders` | POS, Kitchen, Admin | `order.created`, `order.status_changed`, `order.paid` |
| `outlet:{id}:stock` | Admin, Kitchen | `stock.changed`, `stock.low`, `menu_item.availability_changed` |
| `outlet:{id}:board` | Pickup TV board | `order.status_changed` (codes only, no personal data) |
| `order:{trackingToken}` | Customer tracker page | `order.status_changed`, `order.eta` |

---

## 4. Monorepo structure

```
brewops/
├─ apps/
│  ├─ web/            # Next.js: landing, online menu & ordering, /track/[code]
│  ├─ dashboard/      # Admin panel + POS + Kitchen Display + TV board (PWA)
│  └─ api/            # NestJS backend (prisma/ = schema, migrations, seed)
│     └─ src/modules/
│        ├─ auth/          # login, refresh, OTP, guards
│        ├─ rbac/          # permissions, roles, user-role assignment
│        ├─ platform/      # platform admin: tenants, plans, feature flags, catalog
│        ├─ tenants/       # business + outlets + settings (tax, currency, hours, gateway keys)
│        ├─ users/
│        ├─ menu/          # categories, items, variants, modifiers, availability
│        ├─ orders/        # order lifecycle, state machine, KOT
│        ├─ payments/      # cash, gateway, webhooks, refunds, shifts/cash drawer
│        ├─ billing/       # GST engine, invoices, invoice series, credit notes, GST reports
│        ├─ tracker/       # pickup codes, QR tokens, verification
│        ├─ inventory/     # ingredients, recipes, suppliers, purchase orders
│        ├─ stock/         # stock ledger, live levels, alerts, auto-86
│        ├─ customers/
│        ├─ reports/       # sales, item-wise, stock usage, cashier shifts
│        ├─ notifications/
│        └─ audit/         # audit log of every sensitive action
├─ packages/
│  ├─ shared/         # Zod schemas, DTO types, enums, PERMISSIONS catalog
│  ├─ ui/             # shared shadcn components, theme
│  └─ config/         # eslint, tsconfig, tailwind presets
├─ docker-compose.yml # postgres, redis, api, web, dashboard
└─ docs/
```

---

## 5. Role-Based Access Control (RBAC) — detailed design

### 5.0 Two levels of administration (SaaS)

```mermaid
flowchart TD
  PSA["Platform Super Admin (you)<br/>tenant_id = NULL"] -->|owns| CAT[Permission catalog]
  PSA -->|defines| PLANS["Plans → which modules a café gets<br/>(pilot: all)"]
  PSA -->|creates & manages| T1[Café A]
  PSA -->|creates & manages| T2[Café B ...]
  T1 --> OWN["Café Owner<br/>= super admin inside Café A only"]
  OWN -->|creates| ROLES[Roles: Manager, Cashier, Barista...]
  OWN -->|ticks permissions<br/>allowed by plan| ROLES
  OWN -->|adds staff to roles| STAFF[Users, per outlet]
```

| Level | Who | Can do | Cannot do |
|-------|-----|--------|-----------|
| **Platform** | You and your team (`users.tenant_id = NULL`) | Manage the permission catalog, plans and feature flags, create/suspend cafés, view platform-wide usage, support access (audited) | Nothing hidden from the audit log |
| **Café (tenant)** | Café Owner + their staff | Exactly the flow you asked for: create roles, tick permissions, add users to roles — **inside their own café only** | See other cafés, grant permissions their plan doesn't include, edit the catalog |

So "super admin" in your requirement = **Café Owner** for each business, and **Platform Super Admin** sits above all cafés.

### 5.1 Concepts

```mermaid
erDiagram
  USER ||--o{ USER_ROLE : has
  ROLE ||--o{ USER_ROLE : "assigned via"
  OUTLET ||--o{ USER_ROLE : "scoped to (optional)"
  ROLE ||--o{ ROLE_PERMISSION : grants
  PERMISSION ||--o{ ROLE_PERMISSION : "granted by"
```

- **Permission** = one atomic ability, written as `module.action`, e.g. `orders.create`, `orders.cancel`, `inventory.adjust`, `menu.update`, `reports.view`, `users.manage`.
- **Role** = a named bundle of permissions (e.g. *Cashier*, *Barista*, *Kitchen*, *Manager*). Fully editable by the super admin.
- **User Role assignment** = user ↔ role, **optionally scoped to an outlet** (Ravi is *Manager* at Outlet A but only *Cashier* at Outlet B).

### 5.2 The flow you asked for

1. **Platform Super Admin manages permissions** — Platform → *Permissions*: view the catalog, create custom permissions, edit labels/descriptions, group them by module, enable/disable, and map modules to plans.
2. **Café Owner creates roles and assigns permissions** — Café Admin → *Access Control → Roles → New Role* → tick permissions in a module-grouped checklist (with "select all in module"). Only permissions included in the café's plan appear.
3. **Café Owner (or anyone with `users.create`) creates users and assigns them a role** — *Users → New User* → name, phone/email, PIN for POS, role(s), outlet(s).

### 5.3 Important rule about "adding permissions"

A permission only *does* something if the code checks it. So the catalog has two kinds:

| Kind | Source | Editable by super admin |
|------|--------|-------------------------|
| **System permissions** | Defined in `packages/shared/permissions.ts`, auto-synced to the DB on every deploy (seed/upsert) | Label, description, grouping, enable/disable — **not** the key |
| **Custom permissions** | Created in the UI | Fully — used for feature flags / UI sections that check them via `<Can permission="...">` and the generic guard |

This keeps the UI flexible without ever creating a "permission" that silently does nothing — custom ones are clearly marked as such.

### 5.4 Initial permission catalog (seeded)

| Module | Permissions |
|--------|-------------|
| Dashboard | `dashboard.view` |
| Orders | `orders.view`, `orders.create`, `orders.update_status`, `orders.cancel`, `orders.refund`, `orders.apply_discount`, `orders.view_all_outlets` |
| POS | `pos.access`, `pos.open_shift`, `pos.close_shift`, `pos.cash_in_out` |
| Payments | `payments.collect_cash`, `payments.collect_online`, `payments.refund`, `payments.view` |
| Tracker | `tracker.verify_pickup`, `tracker.board_view` |
| Kitchen | `kitchen.view`, `kitchen.update_status` |
| Menu | `menu.view`, `menu.create`, `menu.update`, `menu.delete`, `menu.toggle_availability`, `menu.manage_pricing` |
| Inventory | `inventory.view`, `inventory.create`, `inventory.update`, `inventory.adjust_stock`, `inventory.manage_recipes`, `inventory.manage_suppliers`, `inventory.purchase_orders` |
| Stock | `stock.view_live`, `stock.receive_alerts` |
| Customers | `customers.view`, `customers.manage` |
| Reports | `reports.sales`, `reports.inventory`, `reports.staff`, `reports.export` |
| Users | `users.view`, `users.create`, `users.update`, `users.deactivate` |
| Roles | `roles.view`, `roles.manage` |
| Settings | `settings.view`, `settings.update`, `outlets.manage` |
| Audit | `audit.view` |
| **Platform only** | `platform.tenants.manage`, `platform.plans.manage`, `platform.permissions.manage`, `platform.impersonate`, `platform.usage.view` |

Platform permissions can never be assigned to a café role.

### 5.5 Default roles (seeded, editable)

**Platform roles** (`tenant_id = NULL`):

| Role | Typical permissions |
|------|---------------------|
| **Platform Super Admin** (system, locked) | Everything on the platform; cannot be deleted; at least one must exist |
| Platform Support | `platform.tenants.manage` (read), `platform.impersonate` (time-limited, audited) |

**Café roles** (copied into every new café from a template, then editable by the owner):

| Role | Typical permissions |
|------|---------------------|
| **Café Owner** (system, locked) | Every café permission the plan allows — cannot be deleted or stripped; at least one per café |
| Admin | Everything the owner has except changing the Owner |
| Manager | Orders, menu, inventory, stock, reports, users.view, `orders.refund` |
| Cashier | `pos.*`, `orders.create/view`, `payments.collect_*`, `tracker.verify_pickup` |
| Barista / Kitchen | `kitchen.*`, `orders.view`, `menu.toggle_availability`, `stock.view_live` |
| Store Keeper | `inventory.*`, `stock.*` |

### 5.6 How it is enforced

**Backend (the real security boundary):**

```ts
// orders.controller.ts
@Post(':id/cancel')
@RequirePermissions('orders.cancel')
cancel(@Param('id') id: string, @CurrentUser() user: AuthUser) { ... }
```

- `PermissionsGuard` loads the user's effective permissions for the **current outlet** (from header `X-Outlet-Id`), cached in Redis key `perms:{userId}:{outletId}`.
- **Effective permissions = (permissions of the user's roles) ∩ (modules in the café's plan)**. Downgrading a plan therefore removes access automatically without editing any role.
- A `@PlanFeature('inventory')` decorator blocks whole modules the café's plan doesn't include.
- Cache is invalidated instantly whenever a role's permissions or a user's roles change (Redis pub/sub) — so revoking access takes effect immediately, not when the JWT expires.
- Every query is also filtered by `tenant_id` (Prisma middleware) so one café can never see another café's data.

**Frontend (UX only, not security):**

```tsx
<Can permission="orders.refund"><RefundButton /></Can>
```

Menus, buttons and pages are hidden when the user lacks the permission.

**Safety rules:**

- **No privilege escalation**: a user can only create/assign roles whose permissions are a subset of their own.
- Platform Super Admin and Café Owner roles cannot be deleted, renamed or stripped; the last one of each cannot be deactivated.
- Platform support access to a café ("log in as") is time-limited, shown to the café in its audit log, and requires `platform.impersonate`.
- Sensitive actions (refund, discount over X%, void, stock adjustment, role change) write to `audit_logs` (who, what, before/after, IP, time).
- POS quick-switch: staff log in with a **4–6 digit PIN** on a shared tablet; manager PIN override for restricted actions (e.g. a cashier asks for a manager to approve a refund).

---

## 6. Database design (core tables)

```mermaid
erDiagram
  TENANT ||--o{ OUTLET : has
  TENANT ||--o{ USER : employs
  OUTLET ||--o{ ORDER : receives
  CATEGORY ||--o{ MENU_ITEM : contains
  MENU_ITEM ||--o{ ITEM_VARIANT : "sizes"
  MENU_ITEM }o--o{ MODIFIER_GROUP : "add-ons"
  MENU_ITEM ||--o{ RECIPE_LINE : "made of"
  INGREDIENT ||--o{ RECIPE_LINE : "used in"
  INGREDIENT ||--o{ STOCK_LEVEL : "per outlet"
  INGREDIENT ||--o{ STOCK_MOVEMENT : ledger
  SUPPLIER ||--o{ PURCHASE_ORDER : supplies
  PURCHASE_ORDER ||--o{ PO_LINE : contains
  ORDER ||--o{ ORDER_ITEM : contains
  ORDER_ITEM ||--o{ ORDER_ITEM_MODIFIER : with
  ORDER ||--o{ PAYMENT : "paid by"
  ORDER ||--o{ ORDER_STATUS_HISTORY : timeline
  ORDER ||--|| PICKUP_CODE : "tracked by"
  CUSTOMER ||--o{ ORDER : places
  SHIFT ||--o{ PAYMENT : "cash collected in"
```

| Table | Key columns |
|-------|-------------|
| `tenants` | id, name, slug (subdomain), logo, brand_colors, currency, timezone, plan_id, status (ACTIVE, TRIAL, SUSPENDED), custom_domain (later) |
| `plans` | id, name, price, limits (outlets, users, orders/month) — pilot gets an internal "All features" plan |
| `plan_features` | plan_id, module (`inventory`, `online_ordering`, `reports_advanced`...) |
| `tenant_payment_configs` | tenant_id, provider (RAZORPAY, STRIPE), key_id, **encrypted** key_secret + webhook_secret, mode (test/live) |
| `subscriptions` *(Phase 10)* | tenant_id, plan_id, status, current_period_end, provider_ref |
| `outlets` | id, tenant_id, name, legal_name, address, state_code, opening_hours (JSONB), accepts_online_orders, **gstin, gst_registration_type** (REGULAR, COMPOSITION, UNREGISTERED), **fssai_no**, prices_include_tax, invoice_prefix, service_charge_enabled |
| `tax_classes` | id, tenant_id, name, rate (5 / 18 / 0), sac_hsn_code (996331) |
| `invoice_series` | outlet_id, type (INVOICE, CREDIT_NOTE), financial_year (`26-27`), prefix, **last_number** (incremented under row lock, so no gaps or duplicates) |
| `invoices` | id, outlet_id, order_id, invoice_number, financial_year, doc_type (TAX_INVOICE, BILL_OF_SUPPLY), buyer_name, buyer_gstin, place_of_supply, taxable_value, cgst, sgst, igst, discount, service_charge, round_off, total, status (ISSUED, CANCELLED), issued_at — **immutable once issued** |
| `invoice_lines` | invoice_id, description, sac_hsn, qty, rate, taxable_value, tax_rate, cgst, sgst, igst |
| `credit_notes` | id, invoice_id, number, reason, amounts (same tax columns), issued_at |
| `users` | id, tenant_id (**NULL = platform user**), name, email, phone, password_hash, pin_hash, status, last_login_at |
| `permissions` | id, key (`orders.cancel`), module, scope (PLATFORM / TENANT), label, description, is_system, is_active |
| `roles` | id, tenant_id (**NULL = platform role**), name, description, is_system |
| `role_permissions` | role_id, permission_id |
| `user_roles` | user_id, role_id, outlet_id (nullable = all outlets) |
| `categories` | id, tenant_id, name, sort_order, image, is_active |
| `menu_items` | id, category_id, name, description, image, base_price, tax_class_id, is_veg, tags, is_available, available_channels |
| `item_variants` | id, menu_item_id, name (Small/Medium/Large), price_delta |
| `modifier_groups` / `modifiers` | min/max selection; e.g. "Milk: Oat +₹30" |
| `outlet_menu_overrides` | outlet_id, menu_item_id, price, is_available |
| `ingredients` | id, tenant_id, name, unit (g/ml/pcs), cost_per_unit, reorder_level |
| `recipe_lines` | menu_item_id / variant_id / modifier_id, ingredient_id, quantity |
| `stock_levels` | outlet_id, ingredient_id, quantity_on_hand, **version** (optimistic lock) |
| `stock_movements` | outlet_id, ingredient_id, change (+/-), reason (SALE, PURCHASE, WASTAGE, ADJUSTMENT, RETURN, TRANSFER), ref_id, user_id |
| `suppliers`, `purchase_orders`, `po_lines` | standard purchasing |
| `orders` | id, outlet_id, order_number, **channel** (POS, ONLINE, TABLE_QR), type (DINE_IN, TAKEAWAY, DELIVERY), status, customer_id, table_no, subtotal, tax, discount, total, payment_status, placed_by_user_id, notes |
| `order_items` | order_id, menu_item_id, variant_id, qty, unit_price (snapshot), name (snapshot), tax_rate + sac (snapshot), notes |
| `payments` | order_id, method (CASH, UPI, CARD, ONLINE_GATEWAY), amount, tendered, change, status, gateway_ref, shift_id, idempotency_key |
| `shifts` | outlet_id, user_id, opened_at, opening_cash, closed_at, expected_cash, counted_cash, difference |
| `orders.pickup_code` | short code (e.g. `A7K3`), unique per café per day; the signed QR token is computed from the order, and who collected it is in `order_status_history` |
| `order_status_history` | order_id, from, to, user_id, at |
| `customers` | id, tenant_id, name, phone, email, loyalty_points |
| `audit_logs` | tenant_id, user_id, action, entity, entity_id, before, after, ip, at |

**Rule:** order items store a **snapshot** of name and price, so changing the menu later never changes past bills.

**Tenant isolation (two layers):**
1. Application: a Prisma client extension adds `WHERE tenant_id = :current` to every query on tenant tables, using the tenant resolved from the hostname / JWT.
2. Database: PostgreSQL **Row-Level Security** policies on every tenant table, driven by `SET app.tenant_id` per request. If application code ever forgets a filter, the database still refuses to return another café's rows.
3. Automated test: for every endpoint, "user of Café A requests Café B's record → 404".

---

## 7. Key flows

### 7.1 Order lifecycle (state machine)

```mermaid
stateDiagram-v2
  [*] --> PENDING_PAYMENT: online order created
  [*] --> PLACED: POS order (cash / pay-later)
  PENDING_PAYMENT --> PLACED: payment success (webhook)
  PENDING_PAYMENT --> CANCELLED: payment failed / timeout 15 min
  PLACED --> ACCEPTED: staff accepts (or auto-accept)
  ACCEPTED --> PREPARING: kitchen starts
  PREPARING --> READY: kitchen marks ready
  READY --> COMPLETED: pickup code verified / served
  PLACED --> CANCELLED
  ACCEPTED --> CANCELLED: (orders.cancel)
  COMPLETED --> REFUNDED: (orders.refund)
```

Transitions are allowed only through the `OrderStateMachine` service — never by setting `status` directly — and each transition: checks permission → writes history → emits socket event → triggers side-effects (stock, notification, print).

### 7.2 Online ordering flow (customer)

```mermaid
sequenceDiagram
  actor C as Customer
  participant W as Web (Next.js)
  participant A as API
  participant P as Payment Gateway
  participant K as Kitchen Display
  C->>W: Browse menu (live availability)
  C->>W: Add to cart, checkout (phone + OTP optional)
  W->>A: POST /orders (cart, idempotency-key)
  A->>A: Re-price server-side, validate stock
  A->>P: Create payment order
  A-->>W: order PENDING_PAYMENT + gateway details
  C->>P: Pay (UPI / card)
  P-->>A: Webhook payment.captured (signature verified)
  A->>A: Order -> PLACED, deduct stock, generate pickup code
  A-->>K: socket order.created (+ KOT print job)
  A-->>C: SMS/WhatsApp: code A7K3 + tracker link
  W->>C: Redirect to /track/A7K3 (live status + QR)
```

Never trust prices from the browser — the API always re-calculates totals.

**Per-café payments:** the API creates the payment using **that café's own gateway keys** (`tenant_payment_configs`), so money settles directly into the café's bank account. Webhooks arrive at `/webhooks/razorpay/{tenantId}` and are verified with that café's webhook secret. The platform never holds café money, which avoids needing a payment-aggregator licence. Your own SaaS subscription fee (Phase 10) is billed separately from your own merchant account.

### 7.3 Reception / POS flow (cash & online)

1. Cashier logs in with PIN → **opens shift** with opening cash.
2. Builds order on POS grid (categories → items → variants/modifiers), adds customer name/phone (optional), dine-in table or takeaway.
3. **Payment:**
   - **Cash** → enter tendered amount → system shows change → payment saved to current shift → cash drawer opens.
   - **Online at counter** → dynamic **UPI QR** shown on screen / customer-facing display (or payment link sent by SMS, or card terminal) → POS waits for webhook confirmation via socket → auto-marks paid.
   - **Split payment** (part cash, part UPI) supported.
   - **Pay later** for dine-in (settle bill at the end).
4. Order → PLACED → KOT prints in kitchen, receipt prints with **pickup code + QR**.
5. **Close shift** → cashier counts cash → system shows expected vs counted → difference logged; manager can view shift report.

POS should be a **PWA with offline queue**: if internet drops, cash orders are saved locally (IndexedDB) and synced when back online (orders get a client-generated UUID so sync is idempotent).

### 7.4 Order tracker + pickup code / QR

```mermaid
sequenceDiagram
  actor C as Customer
  participant T as Tracker page / TV board
  participant S as Counter staff (scanner)
  participant A as API
  A->>C: Receipt / SMS shows code "A7K3" + QR
  C->>T: Opens /track/A7K3 (or watches TV board)
  A-->>T: socket: PLACED → PREPARING → READY
  T->>C: "Ready! Show your code at the counter"
  C->>S: Shows QR on phone / says code
  S->>A: POST /tracker/verify {qrToken or code}
  A->>A: Check code belongs to this outlet, status READY, not already collected
  A-->>S: ✅ Order #1042, 2× Latte, 1× Croissant
  S->>A: Confirm handover → COMPLETED
```

- **Short code**: 4 characters from an unambiguous alphabet (no 0/O/1/I), unique per café per day — easy to say out loud.
- **QR** contains a **signed token** (HMAC of order id + code + expiry), so it cannot be guessed or forged.
- Verification blocks double collection (`verified_at` set once) and wrong outlet.
- **TV pickup board**: two columns "Preparing" / "Ready" showing codes only (no names — privacy).
- Optional: sound/vibration on the tracker page when READY.

### 7.5 Live stock management flow

```mermaid
flowchart TD
  O[Order PLACED / paid] --> R[Expand items via recipes<br/>e.g. Latte M = 18g coffee + 200ml milk + 1 cup]
  R --> T[DB transaction:<br/>lock stock_levels rows,<br/>insert stock_movements SALE,<br/>decrement quantity]
  T --> C{Below reorder level?}
  C -- yes --> AL[Emit stock.low alert<br/>+ notify manager]
  C -- no --> E[Emit stock.changed]
  T --> Z{Can any menu item<br/>no longer be made?}
  Z -- yes --> U[Auto-mark item UNAVAILABLE<br/>menu updates live on website + POS]
  X[Order CANCELLED] --> RS[Reverse movements<br/>restore stock]
  P[Purchase order received] --> IN[stock_movements PURCHASE +]
  W[Wastage / manual count] --> ADJ[stock_movements ADJUSTMENT<br/>requires inventory.adjust_stock + audit]
```

- **The ledger (`stock_movements`) is the truth**; `stock_levels` is a fast running total that can always be rebuilt from the ledger.
- Row locking (`SELECT ... FOR UPDATE`) or optimistic `version` column prevents two simultaneous orders over-selling the last item.
- Live dashboard: current levels, colour-coded (OK / low / out), today's consumption, variance between theoretical usage (recipes) and actual counts — this catches waste and theft.

---

## 8. Requirements

### 8.1 Functional requirements (by module)

**Landing website**
- Hero, about, featured menu, gallery, testimonials, location map, opening hours, contact, "Order Online" CTA
- CMS-editable content (from admin), SEO meta, Open Graph, sitemap, fast (Lighthouse ≥ 90)
- Mobile-first, dark/light aesthetic theme, smooth animations

**Menu management**
- Categories, items, images, variants (size), modifiers/add-ons, veg/non-veg/allergen tags
- Per-outlet price & availability overrides; schedule (breakfast menu 7–11 am)
- Instant "sold out" toggle; changes push live to website + POS
- Table QR codes linking to the online menu for that table

**Online ordering**
- Browse, search, cart, notes, **pickup (takeaway) and dine-in (table QR)**. Delivery comes after the pilot (§10, Stage D)
- Customer login by phone OTP (optional guest checkout)
- Online payment, order history, re-order, live tracker

**Order management**
- Unified live order list from all channels with filters, search, timers
- Kitchen Display: tickets by status, bump to next stage, preparation time tracking
- Accept/reject, cancel with reason, refund (full/partial), reprint KOT/receipt

**POS / reception**
- Fast touch grid, PIN login, shift open/close, cash/UPI/card/split, discounts (permission-limited), hold/recall orders, receipt printing, offline mode

**Order tracker**
- Pickup code + signed QR, public tracker page, TV board, scanner verification, SMS/WhatsApp "ready" alert

**Inventory**
- Ingredients with units, recipes (BOM) per item/variant/modifier, suppliers, purchase orders, goods receipt, wastage, stock counts, transfers between outlets

**Live stock**
- Real-time levels, low-stock alerts, auto-86 menu items, consumption & variance reports

**Users / RBAC**
- Permission catalog, roles CRUD with permission checklist, users CRUD with role + outlet assignment, PIN, deactivate, audit log

**Reports**
- Sales (day/week/month, by channel, by payment method), item-wise sales, hourly heat-map, shift/cash reports, stock consumption, top customers; CSV/PDF export

### 8.2 Non-functional requirements
- **Security**: HTTPS, argon2 hashing, rate-limiting on login/OTP, webhook signature verification, tenant isolation, CSRF protection on cookie auth, input validation (Zod), OWASP top-10 review
- **Performance**: POS actions < 200 ms, live updates < 1 s, website LCP < 2.5 s
- **Reliability**: idempotent order & payment APIs, daily DB backups + point-in-time recovery, POS offline queue
- **Compliance**: GST billing and reports (§8.5), PCI-DSS handled by gateway (we never store card data), DPDP Act privacy (consent, customer data export/delete), 6-year retention of tax records
- **Scalability**: stateless API behind a load balancer, Redis adapter for sockets
- **Usability**: large touch targets on POS, works on cheap Android tablets, multilingual-ready (i18n)

### 8.3 Hardware per outlet (recommended)
| Item | Purpose |
|------|---------|
| Tablet / touchscreen PC | POS |
| 80 mm thermal receipt printer (ESC/POS, USB/LAN) | Customer receipt with code + QR |
| Kitchen printer or kitchen tablet | KOT / Kitchen Display |
| 2D barcode/QR scanner (USB) or phone camera | Pickup verification |
| Cash drawer (RJ11 to printer) | Cash payments |
| TV / monitor + cheap Android stick | Pickup board |
| Optional customer-facing display | Shows UPI QR & order total |

### 8.4 Accounts / services you'll need
| Service | Who needs it | Notes |
|---------|--------------|-------|
| Domain + hosting (AWS Mumbai `ap-south-1` or an Indian VPS) | You (platform) | Low latency for Indian cafés |
| Razorpay merchant account | **Each café** (pilot café first) | Business KYC: PAN, GSTIN, bank account. Settles to the café's bank, usually T+2 |
| Razorpay account for SaaS subscriptions | You | Only needed in Stage C |
| SMS provider (MSG91) | You (shared) | OTP + "order ready" SMS. Needs **TRAI DLT** registration of sender ID and each message template — takes a few days, start early |
| WhatsApp Business API (MSG91 / Gupshup / Interakt) | You (shared) | Optional; templates must be approved by Meta |
| Email (Resend / AWS SES) | You | Receipts, staff invites |
| S3 / Cloudflare R2, Sentry, GitHub | You | |

### 8.5 India localisation & GST compliance

> Tax rules below reflect the general position for restaurants as of late 2026. **Confirm the pilot café's exact setup with its CA**; everything is configuration, not hard-coded, so it can follow their advice.

**Basics**
- Currency **INR**, Indian number formatting (`₹1,23,456.00` via `Intl.NumberFormat('en-IN')`), timezone **IST**, reports by **financial year (April–March)**.
- GSTIN is stored **per outlet** (outlets in different states have different GSTINs). Validate format + checksum; derive the state code from the first 2 digits.
- **FSSAI licence number** printed on every bill and shown on the website/menu (FSSAI requirement).
- Veg / non-veg (green/red dot) marks on menu items.

**Each outlet picks its GST registration type** (this decides what the bill looks like):

| Type | Typical café | GST on bill | Document |
|------|--------------|-------------|----------|
| **Regular** (standalone restaurant / café) | Most cafés above the threshold | **5%** (2.5% CGST + 2.5% SGST), no input tax credit | **Tax Invoice** |
| **Regular – restaurant in a hotel with room tariff above ₹7,500** | Hotel cafés | 18% with ITC | Tax Invoice |
| **Composition scheme** | Turnover up to ₹1.5 crore that opted in | **Cannot charge GST to the customer**; café pays 5% of turnover itself | **Bill of Supply** with the line *"Composition taxable person, not eligible to collect tax on supplies"* |
| **Unregistered** | Below the registration threshold | None | Plain bill, no GSTIN |

**Tax engine**
- `tax_classes` (e.g. *Restaurant service 5%*, *Exempt*, *18%*) assigned to menu items; outlet default = 5%. SAC **996331** (restaurant services) on invoices.
- Restaurant supplies are intra-state, so tax is split **CGST + SGST**; IGST is supported in the engine but normally unused.
- Menu prices can be **GST-inclusive** (what customers in India usually expect on menus) **or exclusive**, set per outlet; inclusive prices are reverse-calculated into taxable value + tax.
- Discounts shown on the bill are applied **before** tax (they reduce taxable value).
- Total rounded to the nearest rupee with a separate **Round off** line.
- **Service charge is off by default.** Under CCPA guidelines it can't be added automatically or made compulsory; if a café enables it, it's shown as optional, removable by the cashier on request, and GST is applied on it.

**Invoice rules** (built into the `invoices` table, not the order):
- Invoice is created when the order is paid (or settled, for dine-in pay-later), never edited afterwards.
- **Number series per outlet per financial year**, consecutive with no gaps, max 16 characters, e.g. `MG1/26-27/000123` (exactly 16). Resets every 1 April. Offline POS bills use a separate **per-device series** (e.g. `MG1T1/2627/00012`) so they never collide with server numbers.
- A cancelled invoice keeps its number and is marked CANCELLED (never deleted). Refunds after invoicing create a **Credit Note** with its own series.
- Invoice shows: café legal name, address, GSTIN, FSSAI no., invoice no. & date, place of supply (state), items with qty/rate/taxable value, SAC, CGST/SGST rate & amount, discount, round-off, total, payment method.
- **B2B bills:** cashier can enter the customer's GSTIN and business name (validated); these go to the B2B section of GST reports.
- **E-invoicing (IRN/QR from the IRP)** is only mandatory for businesses with turnover above ₹5 crore and only for B2B — not needed for the pilot. Kept as a later integration (via a GSP such as ClearTax/Masters India).

**GST reports for the café's CA** (CSV/Excel, by financial year and month)
- Sales register (every invoice, every tax column)
- **GSTR-1 ready**: B2B invoices, B2C small summary by rate, HSN/SAC summary, credit notes, document summary (series used, cancelled count)
- **GSTR-3B summary** (outward taxable value and tax by rate)
- Composition outlets: quarterly turnover summary for **CMP-08**
- Records retained at least **6 years** (soft-delete only for financial data)

**Privacy — DPDP Act**
- Ask for clear consent when collecting a customer's phone number; separate opt-in for marketing messages.
- Customer can ask for their data to be deleted; invoices are kept (anonymised) because tax law requires them.

### 8.6 Hosting & deployment — one server in India

Decided 2026-12-14. Prices are rough monthly estimates.

**Server**
- **AWS Lightsail, Mumbai** — 2 vCPU / 4 GB RAM / 80 GB SSD (about ₹2,000/month). Chosen over DigitalOcean Bangalore because moving to full AWS later (RDS, ECS) stays inside the same provider and region.
- Ubuntu LTS, Docker + Docker Compose.
- **Cloudflare** (free plan) in front: DNS, CDN for images/static files, DDoS protection, wildcard `*.yourapp.com` for café subdomains.
- Optional small staging server (1–2 GB, ~₹800–1,000/month); otherwise test on a local Docker setup.

**What runs on it (one `docker-compose.prod.yml`)**

```mermaid
flowchart LR
  CF[Cloudflare] --> CADDY[Caddy<br/>HTTPS, wildcard cert via DNS challenge]
  CADDY --> WEB[web<br/>Next.js]
  CADDY --> DASH[dashboard<br/>admin / POS / KDS]
  CADDY --> API[api<br/>NestJS + Socket.IO]
  API --> PG[(PostgreSQL 16)]
  API --> RD[(Redis)]
  WK[worker<br/>BullMQ jobs] --> PG
  WK --> RD
  PG -. WAL + nightly dump .-> BK[(Cloudflare R2 / S3<br/>off-server backups)]
```

**Backups (the most important part of a single-server setup)**
- Continuous WAL archiving + nightly full backup with **WAL-G / pgBackRest** to Cloudflare R2 or S3 (a different provider/region from the server) → point-in-time restore to any minute.
- Keep 30 daily + 12 monthly backups (tax records need 6 years: yearly archives kept long-term).
- Lightsail snapshot of the whole server weekly.
- **Restore test every month** onto a scratch server — a backup that was never restored is not a backup.

**Security**
- SSH key login only, no root/password login; firewall open only on 80/443 (and SSH limited to your IP if possible); fail2ban; automatic security updates.
- PostgreSQL and Redis are not exposed to the internet (Docker internal network only).
- Secrets (DB password, JWT keys, encryption key for café gateway secrets) in a server-only `.env`, never in git.

**Deploy (CI/CD)**
- Push to `main` → GitHub Actions runs tests → builds Docker images → pushes to GitHub Container Registry → SSHes to the server → runs DB migrations → `docker compose pull && docker compose up -d`.
- Deploy outside café rush hours (e.g. after closing); keep the previous image tag for one-command rollback.

**Monitoring**
- Uptime check every minute (Better Stack / Uptime Kuma) with alerts to your phone.
- Sentry for errors, alerts on disk > 80%, memory and CPU.

**Why POS offline mode matters more here:** with one server, any downtime stops every café. The POS offline queue (§7.3) lets counters keep taking cash orders and printing bills during an outage and syncs when the server is back.

**When to move to managed AWS (Mumbai)** — whichever comes first:
- ~10 paying cafés, or CPU/RAM regularly above ~70%
- A café needs a guaranteed uptime SLA
- Move order: database to **RDS** first (managed backups, failover), then Redis to ElastiCache, then app containers to ECS / multiple servers behind a load balancer. No code changes — only connection strings and deploy scripts.

---

## 9. API surface (overview)

```
Auth        POST /auth/login | /auth/pin-login | /auth/refresh | /auth/logout | /auth/otp/send | /auth/otp/verify
RBAC        GET/POST/PATCH /permissions
            GET/POST/PATCH/DELETE /roles, PUT /roles/:id/permissions
            GET/POST/PATCH /users, PUT /users/:id/roles, POST /users/:id/deactivate
            GET /me/permissions?outletId=
Menu        /categories, /menu-items, /menu-items/:id/availability, /modifier-groups
            GET /public/:tenantSlug/:outletSlug/menu        (public, cached)
Orders      POST /orders, GET /orders, GET /orders/:id, POST /orders/:id/transition
            POST /orders/:id/cancel, POST /orders/:id/refund
Payments    POST /payments/cash, POST /payments/online/intent, POST /webhooks/razorpay/:tenantId
            PUT /settings/payment-gateway   (café connects its own keys)
Platform    /platform/tenants, /platform/plans, /platform/permissions, /platform/usage
            POST /platform/tenants/:id/impersonate   (audited, time-limited)
Shifts      POST /shifts/open, POST /shifts/:id/close, GET /shifts/:id/report
Tracker     GET /public/track/:code, POST /tracker/verify, POST /tracker/:orderId/handover
Inventory   /ingredients, /recipes, /suppliers, /purchase-orders, /purchase-orders/:id/receive
Stock       GET /stock/levels, POST /stock/adjustments, POST /stock/counts, GET /stock/movements
Reports     GET /reports/sales, /reports/items, /reports/stock, /reports/shifts
Settings    /tenant, /outlets, /outlets/:id/settings, /site-content
```

All routes versioned under `/api/v1`, documented automatically with **Swagger/OpenAPI** from NestJS decorators.

---

## 10. Build roadmap (phased)

### Stage A — Build to pilot go-live (~8 weeks)

| Phase | Duration (1–2 devs) | Deliverables |
|-------|--------------------|--------------|
| **0. Foundation** | 1 week | Monorepo, Docker (Postgres + Redis), CI, Prisma schema v1, NestJS skeleton, design system / UI kit, **tenant resolver (subdomain), Prisma tenant scoping + Postgres RLS, cross-tenant isolation tests** |
| **1. Auth + two-level RBAC** | 2 weeks | Login, PIN login, refresh tokens, permission catalog sync, **platform vs café roles**, plans + feature flags (pilot = all features), roles & users screens, guard, `<Can>`, audit log, **platform admin screen to create a café + its owner by hand** |
| **2. Menu** | 1 week | Categories, items, variants, modifiers, images, availability, public menu API |
| **3. POS + Orders + Cash + GST billing** | 2.5 weeks | POS screen, order state machine, cash payment, shifts, KOT printing, Kitchen Display, real-time sockets, **GST engine (inclusive/exclusive, CGST/SGST, round-off), invoice series per financial year, Tax Invoice / Bill of Supply print layout with GSTIN + FSSAI, B2B GSTIN capture, cancel + credit note, basic offline cash orders with per-device invoice series** |
| **4. Tracker** | 1 week | Pickup codes, signed QR, public tracker page, TV board, scanner verification |
| **🚀 Pilot go-live** | 0.5 week | Production deploy, backups, monitoring, hardware setup and staff training at the pilot café. The café starts running **counter orders, cash, kitchen and pickup** on the system |

### Stage B — Finish v1 with the pilot café using it (~6–7 weeks)

Each phase ships to the pilot café as soon as it's ready; their feedback is fixed along the way.

| Phase | Duration | Deliverables |
|-------|----------|--------------|
| **5. Online ordering + payments** | 2 weeks | Customer web ordering, OTP, **per-café gateway keys** (Razorpay), per-café webhooks, UPI QR at POS, notifications |
| **6. Inventory + Live stock** | 2 weeks | Ingredients, recipes, auto-deduction, ledger, alerts, auto-86, suppliers, purchase orders, counts |
| **7. Café landing website** | 1 week | Aesthetic, **themeable** landing template (logo, colours, photos, sections from the admin), filled with the pilot café's brand, SEO. Can run in parallel any time |
| **8. Reports + polish** | 1.5 weeks | Dashboards, exports, **GST reports (sales register, GSTR-1 ready, GSTR-3B summary, CMP-08)**, offline hardening (long outages, sync conflicts), E2E tests, security review, load test |

### Stage C — Open to more cafés (~3–5 weeks, after the pilot is stable)

| Phase | Duration | Deliverables |
|-------|----------|--------------|
| **9. Self-service onboarding** | 1 week | Sign-up, email/phone verification, setup wizard (outlet, tax, menu import from CSV, connect payment gateway), free trial |
| **10. SaaS billing + platform** | 2–3 weeks | Subscription plans and billing for cafés, plan limits, platform dashboard (cafés, usage, health), support impersonation, custom domains with automatic SSL |
| **11. SaaS marketing site** | 1 week | Your product's own website: features, pricing, demo booking, sign-up |

**Timeline:** pilot café live in **~8 weeks**, full v1 at **~14–15 weeks**, open for sign-ups at **~18–20 weeks** (1–2 developers).

**Start in week 1 (they take days or weeks, outside our control):** pilot café's Razorpay KYC, MSG91 account + TRAI DLT sender ID and template approval, collecting the café's GSTIN, FSSAI number and registration type from their CA.

**Pilot success criteria** (decide before Stage C): e.g. 4 weeks with no lost orders, cash shifts reconcile, stock variance under an agreed %, staff can run a rush hour without falling back to paper.

### Stage D — Delivery (after the pilot, ~3–4 weeks)

Decided 2026-12-14: **no delivery in the pilot**. The pilot runs dine-in and takeaway only, which keeps the first launch focused on counter, kitchen, pickup and GST billing.

| Phase | Duration | Deliverables |
|-------|----------|--------------|
| **12. Own delivery** | 2 weeks | Customer addresses, delivery zones (radius or pincodes), minimum order and delivery fee rules (GST applied on the fee), delivery staff role + simple rider app (assigned orders, picked up, delivered, collect cash on delivery), live status on the tracker page, delivery OTP/code handover reusing the pickup-code system |
| **13. Third-party & aggregators** *(optional)* | 1–2 weeks | Book riders through a delivery partner API (e.g. Shadowfax, Porter, Borzo), and/or pull Swiggy/Zomato orders into the same order list and kitchen screen through an integration partner such as UrbanPiper. Pick based on what the pilot café actually uses |

**Kept ready now so delivery slots in without rework:**
- `orders.type` already includes `DELIVERY` (disabled by a feature flag until Stage D)
- Order state machine is designed so delivery states (`OUT_FOR_DELIVERY`, `DELIVERED`) can be added after `READY`
- `delivery` is a plan feature in `plan_features`, so it can later be sold as an add-on
- Pickup code / signed QR is reused as the delivery handover code

**Later ideas:** loyalty points & coupons, table reservations, multi-outlet central kitchen, AI demand forecasting for stock ordering, mobile app (React Native / Expo sharing the same API).

---

## 11. Decisions to confirm

1. ~~SaaS for many cafés, or a product for one business?~~ ✅ **Decided 2026-12-14: SaaS-ready, launch with one pilot café** (see §1).
2. ~~Country / currency / tax~~ ✅ **Decided 2026-12-14: India, INR, GST billing** (see §8.5). Still to collect from the pilot café: GST registration type (regular / composition), GSTIN, FSSAI no., whether menu prices include GST.
3. ~~Delivery in v1 or later?~~ ✅ **Decided 2026-12-14: after the pilot** (§10, Stage D). Pilot = dine-in + takeaway.
4. ~~Hosting budget~~ ✅ **Decided 2026-12-14: one server in India** (AWS Lightsail Mumbai, §8.6); move to managed AWS at ~10 cafés.

All planning decisions are settled. Next: Phase 0 (Foundation).

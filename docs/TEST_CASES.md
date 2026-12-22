# Test Cases — Café Platform (BrewOps)

> Tasks that own these tests: [TASKS.md](TASKS.md) · Design: [PROJECT_PLAN.md](PROJECT_PLAN.md)
> Last updated: 2026-12-14

## Test levels & tools

| Level | Tool | Runs | Covers |
|-------|------|------|--------|
| **Unit** | Vitest | Every commit (CI) | Pricing/GST engine, state machine, code generators, utilities |
| **API / integration** | Vitest or Jest + Supertest, real PostgreSQL + Redis (Testcontainers / CI services) | Every commit (CI) | Endpoints, permissions, tenant isolation, transactions, webhooks |
| **E2E** | Playwright (dashboard, POS, web), Razorpay **test mode** | Every merge to `main` + before release | Full user journeys across apps |
| **Security** | OWASP ZAP baseline, gitleaks, `pnpm audit`, custom isolation suite | CI (fast checks) + before release | §Security |
| **Performance** | k6 | Before go-live and each stage | §Performance |
| **Deployment** | Scripts + manual checklist | On server setup, every deploy (smoke), monthly (restore drill) | §Deployment |
| **Hardware** | Manual at the café | Go-live and when hardware changes | §Hardware |
| **UAT** | Manual with pilot café staff | Pilot go-live | §UAT |

**Conventions**
- Type column: `U` unit · `A` API/integration · `E` E2E · `M` manual · `P` performance · `S` security.
- Money is shown in rupees for readability; tests assert integer **paise**.
- Times are IST unless marked UTC.
- **Rounding rule under test:** each tax component (CGST, SGST) is rounded half-up to the paisa per invoice line; for odd-paisa tax splits CGST takes the extra paisa; the payable total is rounded half-up to the rupee with a separate round-off line. *(Confirm with the pilot café's CA; the rule lives in one function so it can change.)*

**Standard test data (seed `test`)**
- Café A `cafe-a` (outlet A1, Regular GST, 5%, prices **exclusive**, prefix `MG1`), Café B `cafe-b` (outlet B1, Composition), Café C (Unregistered).
- Users in Café A: Owner, Manager (A1), Cashier (A1, PIN 1234), Barista (A1), Manager-at-A1-but-Cashier-at-A2.
- Menu: Latte (S ₹150 / M ₹180), Oat milk +₹30, Croissant ₹100, Bottled water (exempt class) ₹50.

---

## 1. Tenant isolation — `TC-TEN`

| ID | Type | Scenario | Expected |
|----|------|----------|----------|
| TC-TEN-01 | A | Request to `cafe-a.yourapp.com` with an access token issued for Café B | 401, nothing returned |
| TC-TEN-02 | A | Unknown subdomain; suspended café's subdomain | 404; 403 "café suspended" |
| TC-TEN-03 | U/A | Prisma query on a tenant table with no tenant in request context | Throws; request fails with 500 and Sentry event, no data returned |
| TC-TEN-04 | A | Raw SQL `SELECT * FROM orders` with `app.tenant_id = A`; with no `app.tenant_id` set | Only Café A rows; zero rows |
| TC-TEN-05 | A | **Generated suite:** for every `GET/PATCH/DELETE …/:id` route, Café A user requests a Café B record id | 404 every time (not 403, so existence isn't leaked). New routes are picked up automatically |
| TC-TEN-06 | A | Café A user tries to join socket room `outlet:{B1}:orders` | Join refused, no events received |
| TC-TEN-07 | A | Public menu and tracker endpoints on `cafe-a` asked for Café B ids/codes | 404 |

## 2. Authentication — `TC-AUTH`

| ID | Type | Scenario | Expected |
|----|------|----------|----------|
| TC-AUTH-01 | A | Login with correct email + password | 200, access token (15 min), refresh cookie `HttpOnly; Secure; SameSite` |
| TC-AUTH-02 | A | Wrong password; unknown email | Both 401 with the **same** generic message and similar response time |
| TC-AUTH-03 | A | Expired access token → call refresh | 401 on API; refresh returns new pair; previous refresh token no longer valid |
| TC-AUTH-04 | A | Replay an already-used refresh token | 401 and the whole token family revoked (all devices of that session log out) |
| TC-AUTH-05 | A | Logout, then use the refresh cookie | 401 |
| TC-AUTH-06 | A | Owner deactivates a logged-in cashier | Cashier's next request 401 (no waiting for token expiry) |
| TC-AUTH-07 | A | JWT with altered payload, wrong key, or `alg: none` | 401 |
| TC-AUTH-08 | A | PIN login from a device not registered to the outlet | 403 |
| TC-AUTH-09 | A | 5 wrong PINs for one user | Locked 15 min; manager can unlock; audited |
| TC-AUTH-10 | A | 11 login attempts in 1 minute from one IP | 11th → 429 |
| TC-AUTH-11 | A | Password reset token used twice; used after 30 min | Second use 400; expired 400 |
| TC-AUTH-12 | A | Customer OTP: correct; 3 wrong attempts; after 5 min | Login; OTP invalidated; expired |
| TC-AUTH-13 | A | 4th OTP request for one phone within 15 min | 429, no SMS sent |

## 3. Roles & permissions — `TC-RBAC`

| ID | Type | Scenario | Expected |
|----|------|----------|----------|
| TC-RBAC-01 | A | Cashier calls `POST /orders/:id/refund` | 403 |
| TC-RBAC-02 | A | Manager (has `orders.refund`) calls the same | 200 |
| TC-RBAC-03 | A | Owner removes `orders.refund` from Manager role while a manager is logged in | Manager's **next** request → 403 without re-login (cache invalidated) |
| TC-RBAC-04 | A | User is Manager at A1, Cashier at A2; refund with `X-Outlet-Id: A2` then `A1` | 403 then 200 |
| TC-RBAC-05 | A | Café on a plan without `inventory`; Owner calls `/ingredients` | 403 "not in your plan"; inventory permissions hidden in role editor |
| TC-RBAC-06 | U | CI route scan finds a controller method with no permission/public decorator | CI fails, naming the route |
| TC-RBAC-07 | A | Manager with `roles.manage` but without `orders.refund` creates a role containing `orders.refund` | 403 (no privilege escalation) |
| TC-RBAC-08 | A | Delete or rename the Owner role | 409 |
| TC-RBAC-09 | A | Remove any permission from the Owner role | 409 |
| TC-RBAC-10 | A | Add `platform.tenants.manage` to a café role | 400 |
| TC-RBAC-11 | A | Two cafés each create a role "Senior Cashier"; same café creates it twice | Both OK; duplicate in one café → 409 |
| TC-RBAC-12 | A | Deactivate the only active Owner | 409 |
| TC-RBAC-13 | A | User with `users.create` assigns a new user a role with more permissions than their own | 403 |
| TC-RBAC-14 | A | Catalog sync: new key added in code; key removed from code; label edited by platform admin | New key appears; removed key inactive and gone from effective permissions; edited label kept |
| TC-RBAC-15 | A | Role permission change | Audit row: actor, role, before/after permission lists, IP, time |
| TC-RBAC-16 | A | Platform support impersonates café (Phase 10) | Needs `platform.impersonate` + reason; expires in 30 min; write actions blocked in read-only mode; shown in café's audit log |

## 4. Menu — `TC-MENU`

| ID | Type | Scenario | Expected |
|----|------|----------|----------|
| TC-MENU-01 | A | Create category, item with variants S/M and modifier group "Milk" (min 0, max 1) | Saved; returned in sort order |
| TC-MENU-02 | A | Order item with 2 options from a max-1 modifier group; required group missing | 400 for both |
| TC-MENU-03 | A | Delete an item that appears in past orders | Item archived, not deleted; old orders/invoices unchanged |
| TC-MENU-04 | A | Upload a PDF; upload a 6 MB image; upload a JPG | Rejected; rejected; stored as WebP (thumb + large) |
| TC-MENU-05 | A/E | Mark Latte sold out | POS and public menu show it unavailable within 1 s; ordering it → 409 |
| TC-MENU-06 | A | Breakfast item scheduled 07:00–11:00 IST, order at 11:01 IST | 409 item unavailable |
| TC-MENU-07 | A | Public menu response | No cost price / recipe / internal fields; reflects an edit immediately (cache invalidated) |
| TC-MENU-08 | A | Outlet A2 price override for Croissant ₹110 | A2 POS & menu show ₹110; A1 still ₹100 |

## 5. Pricing & GST engine — `TC-GST` (unit, exhaustive)

| ID | Type | Scenario | Expected |
|----|------|----------|----------|
| TC-GST-01 | U | Exclusive, 5%: 2 × Croissant ₹100 | Taxable 200.00 · CGST 5.00 · SGST 5.00 · Total 210.00 · Round-off 0.00 |
| TC-GST-02 | U | Inclusive, 5%: 1 item ₹105 | Taxable 100.00 · CGST 2.50 · SGST 2.50 · Total 105.00 |
| TC-GST-03 | U | Inclusive, 5%: 1 item ₹150 | Taxable 142.86 · CGST 3.57 · SGST 3.57 · Total 150.00 |
| TC-GST-04 | U | Inclusive, 5%: 1 item ₹130 (odd-paisa tax 6.19) | Taxable 123.81 · CGST 3.10 · SGST 3.09 · Total 130.00 |
| TC-GST-05 | U | Exclusive, 5%: taxable ₹157 | CGST 3.93 · SGST 3.93 · Sum 164.86 · Round-off +0.14 · **Payable 165.00** |
| TC-GST-06 | U | Exclusive: 2 × ₹100 with 10% bill discount | Discount 20.00 before tax · Taxable 180.00 · CGST 4.50 · SGST 4.50 · Total 189.00 |
| TC-GST-07 | U | Exclusive: 2 × Latte M ₹180 + Oat milk ₹30 | Taxable 420.00 · CGST 10.50 · SGST 10.50 · Total 441.00 |
| TC-GST-08 | U | Composition outlet: 2 × ₹100 | Document = **Bill of Supply** · no tax lines · Total 200.00 · composition declaration text present |
| TC-GST-09 | U | Unregistered outlet: 2 × ₹100 | Plain bill · no GSTIN · no tax lines · Total 200.00 |
| TC-GST-10 | U | Service charge on (5%), exclusive, items ₹200; then cashier removes it | SC 10.00 · Taxable 210.00 · CGST 5.25 · SGST 5.25 · 220.50 → Round-off +0.50 → **221.00**; removed → 210.00 |
| TC-GST-11 | U | Mixed classes: Croissant ₹100 (5%) + Bottled water ₹50 (exempt), exclusive | Tax only on Croissant (2.50 + 2.50) · lines show their own rate · Total 155.00 |
| TC-GST-12 | U | Property test: 10,000 random carts (qty, variants, modifiers, discounts, inclusive/exclusive) | Always: taxable + CGST + SGST + SC + round-off = payable; integers only; \|CGST − SGST\| ≤ 1 paisa; never negative |
| TC-GST-13 | U/A | GSTIN validation: known-valid GSTIN; same GSTIN with last character changed; 14 chars | Accepted; rejected (checksum); rejected (length) |
| TC-GST-14 | A | Outlet address in Karnataka, GSTIN starting `27` (Maharashtra) | Rejected: GSTIN state doesn't match outlet state; GSTIN `29…` accepted, `state_code = 29` |

## 6. Invoices — `TC-INV`

| ID | Type | Scenario | Expected |
|----|------|----------|----------|
| TC-INV-01 | A | First paid order of outlet A1 in FY 2026-27 | Invoice `MG1/26-27/000001` (16 characters) |
| TC-INV-02 | A | 50 orders paid concurrently at A1 | Numbers 000001–000050, no gaps, no duplicates |
| TC-INV-03 | A | Failure after the number is allocated (transaction rolls back) | Number not consumed; next invoice takes it; no gap |
| TC-INV-04 | A | Paid at 2027-03-31 18:29 UTC (23:59 IST) and at 18:31 UTC (00:01 IST, 1 Apr) | First in `26-27` series; second is `MG1/27-28/000001` |
| TC-INV-05 | A | Set an invoice prefix that makes the full number exceed 16 characters | Settings rejected with explanation |
| TC-INV-06 | A | Cancel invoice 000007 | Status CANCELLED, number kept, never reused; listed in document summary as cancelled |
| TC-INV-07 | A | Partial refund ₹105 on a ₹210 invoice | Credit note in its own series, referencing the invoice, taxable 100.00 + CGST 2.50 + SGST 2.50 |
| TC-INV-08 | A | Try to edit an issued invoice via API; direct SQL `UPDATE invoices SET total = …` | API 409; DB trigger blocks the update |
| TC-INV-09 | A | B2B bill with valid buyer GSTIN + name; with invalid GSTIN | Stored & printed; rejected |
| TC-INV-10 | E | Reprint an invoice | Same number, marked "DUPLICATE" |

## 7. Orders — `TC-ORD`

| ID | Type | Scenario | Expected |
|----|------|----------|----------|
| TC-ORD-01 | A | Client sends Croissant at ₹1 | Server prices it at ₹100; client price ignored |
| TC-ORD-02 | A | Same `Idempotency-Key` sent twice | One order; second call returns the same order |
| TC-ORD-03 | A | Order containing a sold-out item | 409 naming the item |
| TC-ORD-04 | A | Order containing Café B's item id | 400/404 |
| TC-ORD-05 | U | Every allowed transition in §7.1; `READY → PLACED`, `COMPLETED → PREPARING` | Allowed ones pass; invalid → error |
| TC-ORD-06 | A | Barista without `kitchen.update_status` bumps an order | 403 |
| TC-ORD-07 | A | Each transition | `order_status_history` row with from/to, user, time |
| TC-ORD-08 | A | Cancel without reason; cancel a COMPLETED order | 400; 409 (use refund) |
| TC-ORD-09 | A | List orders for "today" at 00:30 IST | Uses IST day boundaries, not UTC |
| TC-ORD-10 | A | New order at A1 | `order.created` reaches A1 POS/KDS < 1 s; A2 clients get nothing |
| TC-ORD-11 | A | Cashier (limit 10%) gives 20% discount; again with manager PIN | 403; applied and audited with manager's id |
| TC-ORD-12 | A | Discount larger than subtotal; 100% discount without permission | 400; 403 |
| TC-ORD-13 | A | Café rejects a paid online order | CANCELLED, refund started, customer notified |

## 8. Shifts & cash — `TC-SHIFT`

| ID | Type | Scenario | Expected |
|----|------|----------|----------|
| TC-SHIFT-01 | A | Cash payment with no open shift on the device | 409 "open a shift first" |
| TC-SHIFT-02 | A | Opening 1,000 + cash sales 2,450 + cash-in 200 − cash-out 300; counted 3,300 | Expected 3,350 · Difference −50 recorded and shown on report |
| TC-SHIFT-03 | A | Open a second shift on the same device | 409 |
| TC-SHIFT-04 | A | Shift report | Totals per payment method equal the sum of that shift's payments |

## 9. Payments — `TC-PAY`

| ID | Type | Scenario | Expected |
|----|------|----------|----------|
| TC-PAY-01 | A | Total 189, tendered 200; tendered 150 | Change 11; rejected |
| TC-PAY-02 | A | Split 189 = 100 cash + 89 UPI | Order paid only after both succeed; receipt lists both |
| TC-PAY-03 | A | Create Razorpay order | Amount in paise equals server total; café's own keys used |
| TC-PAY-04 | A | Webhook with invalid signature | 401, no state change, event logged |
| TC-PAY-05 | A | Same webhook event delivered twice | Processed once |
| TC-PAY-06 | A | Webhook amount ≠ order total | Order not marked paid; alert raised |
| TC-PAY-07 | A | Webhook to `/webhooks/razorpay/{A}` signed with Café B's secret | Rejected |
| TC-PAY-08 | A | Webhook arrives before the browser's success callback | Order PLACED from webhook; later callback harmless |
| TC-PAY-09 | A | Payment captured after the 15-min auto-cancel | Automatic refund + alert to manager |
| TC-PAY-10 | A | GET payment-gateway settings; inspect DB | Secret never returned; stored as ciphertext |
| TC-PAY-11 | E | POS UPI QR paid from phone (test mode); QR left unpaid | POS updates to paid automatically; QR expires, can regenerate |
| TC-PAY-12 | A | Refund more than paid; two partial refunds summing to total | 400; both OK, third refused |

## 10. Offline POS — `TC-OFF`

| ID | Type | Scenario | Expected |
|----|------|----------|----------|
| TC-OFF-01 | E | Network disconnected | Offline banner; cash order saved locally |
| TC-OFF-02 | E | Offline cash order at device T1 | Bill printed `MG1T1/2627/00001` with full GST layout |
| TC-OFF-03 | E | Reconnect; then force the sync to retry | Each queued order created exactly once |
| TC-OFF-04 | A | Device series vs server series; device rebooted between offline orders | No collisions; device numbering continues without gaps |
| TC-OFF-05 | E | Try UPI, refund, accepting online orders while offline | Disabled with a clear message |
| TC-OFF-06 | E | Reload the tab / restart the tablet while offline | Queue still there |
| TC-OFF-07 | E/P | 4-hour outage, 300 queued orders | All synced; stock, shift and reports correct |

## 11. Tracker & pickup — `TC-TRK`

| ID | Type | Scenario | Expected |
|----|------|----------|----------|
| TC-TRK-01 | U | Generate 100,000 codes | Only allowed alphabet; never `0 O 1 I L` |
| TC-TRK-02 | A | 1,000 orders in one outlet-day; same code next day | All unique within the day (across the whole café); reuse allowed on another day |
| TC-TRK-03 | A | QR token with one character changed | Rejected "invalid code" |
| TC-TRK-04 | A | QR token older than its expiry (24 h) | Rejected "expired" |
| TC-TRK-05 | E | Open `/track/{code}` | Status, item count, outlet name; **no** customer name or phone |
| TC-TRK-06 | E | Kitchen marks READY | Tracker updates < 1 s without refresh; sound/vibration |
| TC-TRK-07 | E | TV board through a full order; network drop for 30 s | Code moves Preparing → Ready → removed after collection; board reconnects by itself |
| TC-TRK-08 | E | Scan QR of a READY order | Shows items; confirm → COMPLETED |
| TC-TRK-09 | A | Verify the same code again | Refused: "Already collected at 10:42 by Ravi" |
| TC-TRK-10 | A | Code from outlet A2 scanned at A1 | Refused |
| TC-TRK-11 | A | Verify an order still PREPARING | Warning, handover blocked unless manager override |

## 12. Stock — `TC-STK`

| ID | Type | Scenario | Expected |
|----|------|----------|----------|
| TC-STK-01 | U | Recipe 0.2 l milk, stock kept in ml | Deducts 200 ml |
| TC-STK-02 | A | Latte M placed | Coffee −18 g, milk −200 ml, cup −1; movements reference the order |
| TC-STK-03 | A | That order cancelled | Movements reversed; levels back to start |
| TC-STK-04 | A | 20 Latte orders in parallel | Final level = start − 20 × recipe (no lost updates) |
| TC-STK-05 | A | Latte + Oat milk modifier | Oat milk deducted, dairy milk not |
| TC-STK-06 | A | Milk crosses reorder level, then more sales | One alert only until restocked |
| TC-STK-07 | E | Milk below 200 ml; then restocked | Latte auto-unavailable on POS + web; available again after restock |
| TC-STK-08 | A | Manager forces Latte "available" while computed unavailable | Override wins, warning shown |
| TC-STK-09 | A | Receive 5 kg of a 10 kg PO | Stock +5 kg; PO partially received; weighted-average cost updated |
| TC-STK-10 | A | Count 900 ml vs system 1,000 ml; same by a cashier | Adjustment −100 ml, audited, in variance report; cashier → 403 |
| TC-STK-11 | A | Transfer 2 kg A1 → A2 | A1 −2 kg at dispatch; A2 +2 kg at receipt; in-transit in between |
| TC-STK-12 | A | Corrupt `stock_levels` by hand, run consistency job | Mismatch detected, alert sent |

## 13. Website — `TC-WEB`

| ID | Type | Scenario | Expected |
|----|------|----------|----------|
| TC-WEB-01 | P | Lighthouse (mobile) on landing and menu pages | ≥ 90 performance, accessibility, SEO |
| TC-WEB-02 | A/E | Two cafés' subdomains | Each has own title, OG image, sitemap, JSON-LD `Restaurant`, FSSAI number |
| TC-WEB-03 | E | 360 px wide screen | No horizontal scroll; tap targets ≥ 44 px |
| TC-WEB-04 | E | Visit outside opening hours | Ordering disabled, next opening time shown |

## 14. Reports — `TC-RPT`

| ID | Type | Scenario | Expected |
|----|------|----------|----------|
| TC-RPT-01 | A | Sales register for a month incl. an order at 23:50 IST on the last day | Total = sum of issued invoices; cancelled listed but excluded; 23:50 IST order inside the month |
| TC-RPT-02 | A | GSTR-1 B2B section | Only invoices with a buyer GSTIN |
| TC-RPT-03 | A | HSN/SAC summary | Grouped by SAC + rate; matches the register |
| TC-RPT-04 | A | Document summary | Per series (server, each offline device, credit notes): from/to numbers, issued, cancelled |
| TC-RPT-05 | A | CMP-08 for the composition outlet | Quarterly turnover; no tax collected |
| TC-RPT-06 | A | Export 100,000 rows | Runs in background; emailed link expires in 24 h |

## 15. Notifications — `TC-NOT`

| ID | Type | Scenario | Expected |
|----|------|----------|----------|
| TC-NOT-01 | A | Order READY, SMS provider fails twice then succeeds | Sent on 3rd try with DLT template; order flow never blocked; failures logged |
| TC-NOT-02 | A | Customer opted out of marketing | No promotional messages; order messages still sent |

## 16. Security — `TC-SEC`

| ID | Type | Scenario | Expected |
|----|------|----------|----------|
| TC-SEC-01 | S | OWASP ZAP baseline on web, dashboard, API | No high-risk findings |
| TC-SEC-02 | A/E | `<script>`/SQL payloads in item name, order notes, customer name | Stored safely; rendered escaped on POS, KDS, receipt, web |
| TC-SEC-03 | A | Login/PIN/OTP brute force and account enumeration | Rate-limited; identical errors |
| TC-SEC-04 | A | 31 tracker lookups by short code in a minute from one IP (signed QR links: 300) | 429 |
| TC-SEC-05 | S | gitleaks on repo; DB inspection | No secrets in git; gateway secrets encrypted at rest |
| TC-SEC-06 | A | IDOR across cafés | Covered by TC-TEN-05 |
| TC-SEC-07 | U | Route without auth decorator | CI fails (TC-RBAC-06) |
| TC-SEC-08 | A | Response headers; forced server error | HSTS, CSP, X-Content-Type-Options, frame protection; no stack trace in body |
| TC-SEC-09 | A | Upload SVG with script; reuse presigned URL for another key | Rejected; denied |
| TC-SEC-10 | A | Customer deletion; customer data export | Personal fields anonymised, invoices kept; export returns all their data as JSON |
| TC-SEC-11 | S | `pnpm audit` / Dependabot | No critical vulnerabilities at release |
| TC-SEC-12 | A | Cross-site POST to the refresh endpoint | Rejected (SameSite + CSRF check) |

## 17. Performance (k6) — `TC-PERF`

| ID | Type | Scenario | Expected |
|----|------|----------|----------|
| TC-PERF-01 | P | One outlet rush: 3 POS + online, 120 orders/hour for 1 hour | p95 POS API < 200 ms, 0 errors |
| TC-PERF-02 | P | 50 cafés × 60 orders/hour on the 4 GB server | p95 < 300 ms, CPU < 70%, RAM < 80% |
| TC-PERF-03 | P | 200 connected socket clients | Event delivery p95 < 1 s |
| TC-PERF-04 | P | Public menu at 100 req/s | p95 < 100 ms (cached) |
| TC-PERF-05 | P | 200 concurrent payments in one outlet | Invoice numbers gap-free, no duplicates, no deadlocks |

## 18. Deployment & operations — `TC-DEP`

| ID | Type | Scenario | Expected |
|----|------|----------|----------|
| TC-DEP-01 | A | `/health`; stop Postgres and call again | 200 with db/redis OK; 503 |
| TC-DEP-02 | M | Fresh server: `docker compose -f docker-compose.prod.yml up -d` | All containers healthy; valid HTTPS on apex and `cafe-a.yourapp.com` |
| TC-DEP-03 | M | Kill the api container; reboot the server | Restarts by itself < 30 s; all services back after reboot |
| TC-DEP-04 | M | Deploy via pipeline; then deploy a build whose smoke test fails | Migrations run first, smoke test (login demo café, create + pay test order) passes; failed one rolls back automatically |
| TC-DEP-05 | M | Manual rollback command | Previous version live < 5 min |
| TC-DEP-06 | S | External port scan | Only 80/443 (+ SSH from allowed IP); Postgres/Redis unreachable |
| TC-DEP-07 | S | SSH with password; SSH as root | Both refused |
| TC-DEP-08 | M | Check R2 after 24 h; break backup credentials | Nightly base backup + continuous WAL present; failure alert received |
| TC-DEP-09 | M | **Restore drill** (monthly): point-in-time restore to a scratch server, 10 minutes ago | Data matches; total time recorded (target < 1 hour) |
| TC-DEP-10 | M | Stop the api; fill disk to 80% | Phone alert within 2 min; disk alert |
| TC-DEP-11 | A | Start api with a required env var missing | Refuses to start with a clear message |
| TC-DEP-12 | A | Run new migrations against a copy of production data | Succeed; previous app version still works with the new schema (expand/contract) |

## 19. Hardware (at the café) — `TC-HW`

| ID | Type | Scenario | Expected |
|----|------|----------|----------|
| TC-HW-01 | M | Print Tax Invoice, Bill of Supply and credit note on the 80 mm printer | Nothing cut off; ₹ symbol prints correctly; all GST fields legible |
| TC-HW-02 | M | Scan the receipt QR with a phone and the USB scanner | Both open/verify the right order |
| TC-HW-03 | M | Cash payment; UPI payment | Drawer opens for cash only |
| TC-HW-04 | M | Place order | KOT prints in the kitchen < 2 s with modifiers and notes in large font |
| TC-HW-05 | M | USB scanner on the verify screen | Works without clicking into a field first |
| TC-HW-06 | M | Printer offline / out of paper | POS shows error; job retried; order not lost |
| TC-HW-07 | M | TV board running 12 hours | No freezing or memory growth |

## 20. End-to-end journeys (Playwright) — `TC-E2E`

| ID | Scenario | Expected |
|----|----------|----------|
| TC-E2E-01 | Owner creates role "Barista" with kitchen permissions → creates a user with it → user logs in | User sees only the Kitchen screen; other URLs → "no access" |
| TC-E2E-02 | Cashier PIN login → open shift → Latte M + Oat milk + Croissant → cash ₹500 → receipt preview | Correct GST bill and change; KDS shows the ticket; kitchen bumps to READY |
| TC-E2E-03 | Customer opens tracker for that order → kitchen marks READY → counter scans QR | Tracker turns "Ready"; order COMPLETED; TV board clears the code |
| TC-E2E-04 | Customer on web: browse → cart → OTP → pay (Razorpay test) | Redirect to tracker; POS rings with the new order; invoice issued |
| TC-E2E-05 | Table QR (table 5) → order → pay at counter | Order shows "Table 5"; cashier settles it; invoice issued |
| TC-E2E-06 | Owner adds an ingredient, recipe and count → the counter sells the last portion → stock in → purchase order received in two parts | Item sells out on the POS by itself, low-stock message; "available" by hand wins; back on after the delivery; stock adds up |
| TC-E2E-07 | Owner changes headline, colour and photo under Website → publishes | Preview follows at once; visitors see it only after publishing; policies appear when written |

## 21. SaaS (Stage C) — `TC-SAAS`

| ID | Type | Scenario | Expected |
|----|------|----------|----------|
| TC-SAAS-01 | A | Platform creates a café; then force a failure halfway | Tenant, outlet, owner, role templates all created; on failure nothing is created |
| TC-SAAS-02 | A/E | Suspend café; reactivate | Staff can't log in, public site shows "temporarily unavailable"; everything back after reactivation |
| TC-SAAS-03 | A | Sign up with a taken subdomain; with `www`, `api`, `admin` | Rejected |
| TC-SAAS-04 | A | Owner hasn't verified phone/email | Café stays inactive |
| TC-SAAS-05 | A | Menu CSV with 3 bad rows | Row-level error report; nothing imported until fixed |
| TC-SAAS-06 | A | Trial expires | Read-only mode; data intact; export allowed |
| TC-SAAS-07 | A | Subscription payment succeeds (test mode) | Plan active; platform's GST invoice issued to the café |
| TC-SAAS-08 | A | Plan allows 1 outlet; create a 2nd | 403 with upgrade message |
| TC-SAAS-09 | A | Renewal fails | Retries; 7-day grace; suspended; paying reactivates |
| TC-SAAS-10 | A | Custom domain not yet verified | TLS "ask" endpoint denies → no certificate issued |

## 22. Delivery (Stage D) — `TC-DEL`

| ID | Type | Scenario | Expected |
|----|------|----------|----------|
| TC-DEL-01 | A | `DELIVERY` order with feature off; on | 403; allowed |
| TC-DEL-02 | A | Address outside the delivery zone | Rejected at checkout |
| TC-DEL-03 | U | Delivery fee on a restaurant order | Fee taxed with the order as one composite supply (confirm with CA) |
| TC-DEL-04 | A | Rider opens another rider's order; collects COD | 404; cash tied to the rider's shift |
| TC-DEL-05 | E | Customer shows delivery code | Order → DELIVERED; tracker updated |
| TC-DEL-06 | A | Swiggy/Zomato order via integration | Appears in order list + KDS, deducts stock; **no café tax invoice** (GST paid by the aggregator under section 9(5)); reported separately |

## 23. Pilot acceptance (UAT, at the café) — `TC-UAT`

| ID | Scenario | Pass when |
|----|----------|-----------|
| TC-UAT-01 | Cashier takes 10 typical orders | Each < 30 s from first tap to receipt |
| TC-UAT-02 | Full rush hour on the system | No paper fallback needed |
| TC-UAT-03 | Day close | Every shift reconciles within the agreed tolerance |
| TC-UAT-04 | Kitchen uses KDS/KOT all day | No missed or duplicated tickets |
| TC-UAT-05 | CA reviews Tax Invoice / Bill of Supply, credit note, monthly GST report | Signed off |
| TC-UAT-06 | One week of pickups by code/QR | No wrong handovers |
| TC-UAT-07 | Server-down drill: stop api 15 min in a quiet hour | Counter keeps billing offline; everything syncs |
| TC-UAT-08 | Owner creates "Senior Cashier" with discount permission and assigns staff | Staff gets exactly that access, nothing more |

---

## Release gates

| Gate | Must pass |
|------|-----------|
| **Every pull request** | All `U` and `A` tests, TC-RBAC-06, TC-TEN-05, TC-SEC-05 (gitleaks), lint, typecheck, build |
| **Merge to `main`** | Above + TC-E2E-01…03 + deploy smoke test (TC-DEP-04) |
| **Pilot go-live (Stage G)** | All Stage A tests (TEN, AUTH, RBAC, MENU, GST, INV, ORD, SHIFT, PAY-01/02, OFF-01…06, TRK), TC-SEC-01…12, TC-PERF-01/03/05, TC-DEP-01…12, TC-HW-01…07, TC-UAT-05 before day 1, rest of TC-UAT during week 1 |
| **Online ordering live (P5)** | TC-PAY-03…12, TC-AUTH-12/13, TC-E2E-04/05, TC-NOT |
| **v1 complete (end of Stage B)** | Everything in sections 1–20, TC-PERF-01…05 |
| **Open to sign-ups (Stage C)** | TC-SAAS-01…10, full TC-SEC re-run, TC-PERF-02 |
| **Delivery live (Stage D)** | TC-DEL-01…06 |

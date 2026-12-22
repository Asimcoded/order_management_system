# Things to gather

Accounts, keys, documents and café details BrewOps needs before the pilot goes live. Tick each box when you have it.

> **Never write passwords, API keys or secrets in this file.** It is saved in Git. Keep them in a password manager (Bitwarden, 1Password); they go into the server's `.env` or the dashboard later. Don't send them by chat or email. Here, only tick the box. The same goes for PAN, bank details and ID documents.

## 1. Start now (approval takes days)

| What | Who applies | Needed for |
| --- | --- | --- |
| Razorpay account and KYC (section 2) | The café | Online ordering (Phase 5) |
| MSG91 and TRAI DLT (section 3) | You | Phone OTP and "order ready" SMS (Phase 5) |
| Café's GST details, checked by its CA (section 4) | The café and its CA | Pilot go-live |
| Domain name (section 5) | You | Pilot go-live; Razorpay also asks for a website |

## 2. Razorpay (the café's own account)

Each café uses its own account, so customer money goes straight to that café's bank. Sign up at <https://razorpay.com>.

**The café keeps these ready for KYC** (Razorpay shows the exact list for its business type):

- [ ] Business PAN, or the owner's PAN for a proprietorship
- [ ] GST certificate
- [ ] Business proof (Shop & Establishment, Udyam, or incorporation certificate)
- [ ] Bank account number, IFSC and a cancelled cheque or statement
- [ ] Owner's identity and address proof
- [ ] Owner's mobile number and email
- [ ] Website with contact, terms, privacy and refund/cancellation pages

**Collect from the Razorpay dashboard:**

- [ ] Test Key ID and Key Secret (available before KYC is approved; enough to start building)
- [ ] KYC approved, live mode on
- [ ] Live Key ID and Key Secret (the secret is shown once: save it immediately)
- [ ] UPI and cards enabled on the account
- [ ] UPI QR codes enabled (for payment at the counter)

**Connect it to BrewOps** (dashboard → _Online payments_, signed in as the owner):

- [ ] Key ID and Key Secret entered; "Test connection" works
- [ ] Webhook secret made up in a password manager (12 or more characters) and entered there
- [ ] Webhook added in the Razorpay dashboard with the address, secret and events that page shows
- [ ] Payment capture set to automatic in the Razorpay dashboard

## 3. MSG91 and TRAI DLT (your account, shared by all cafés)

Indian law requires business SMS senders and message texts to be registered on a DLT portal, run by the telecom operators (Jio, Airtel, Vi and others).

- [ ] MSG91 account at <https://msg91.com>
- [ ] DLT registration as a business ("Principal Entity"). Usually asks for PAN, GST or business proof, and an authorisation letter
- [ ] DLT Entity ID
- [ ] Sender ID (header) approved, 6 letters, e.g. `BREWOP`
- [ ] MSG91 linked as your telemarketer on the DLT portal
- [ ] OTP template approved, with its Template ID
- [ ] "Order confirmed" template approved, with its Template ID
- [ ] "Order ready" template approved, with its Template ID
- [ ] "Order cancelled" template approved, with its Template ID
- [ ] MSG91 Auth Key
- [ ] SMS balance added

Draft texts to submit (`{#var#}` is the part that changes):

- **OTP:** `{#var#} is your OTP to sign in at {#var#}. Valid for 5 minutes. Do not share it with anyone.`
- **Order confirmed:** `{#var#}: order {#var#} is confirmed. Track it: {#var#}`
- **Order ready:** `{#var#}: order {#var#} is ready. Show code {#var#} at the counter.`
- **Order cancelled:** `{#var#}: order {#var#} was cancelled. {#var#}`

Links may also need approval (whitelisting) on the DLT portal, so settle the domain first.

**Optional, WhatsApp messages:**

- [ ] Meta Business account, verified
- [ ] A phone number not already used on WhatsApp
- [ ] Message templates approved by Meta

## 4. Pilot café details

**For GST bills, confirmed by the café's CA:**

- [ ] Legal name, exactly as on the GST certificate: ____________________
- [ ] Outlet name customers know: ____________________
- [ ] Full address, city, state, 6-digit PIN code: ____________________
- [ ] Phone number to print on the bill: ____________________
- [ ] GST registration: Regular / Composition / Unregistered
- [ ] GSTIN (15 characters): ____________________
- [ ] FSSAI licence number (14 digits): ____________________
- [ ] Do menu prices already include GST? Yes / No
- [ ] GST rate for the items (most restaurants 5%), and any exempt items: ____________________
- [ ] Service charge? If yes, how much: ____________________
- [ ] Bill number prefix, up to 3 letters or digits, e.g. `MG1`: ____________________

**For setting up the system:**

- [ ] Short name for the web address, e.g. `mycafe` → `mycafe.yourdomain.com`: ____________________
- [ ] Owner's name and email for sign-in
- [ ] Opening hours for each day
- [ ] Menu: categories, items, prices, veg/egg/non-veg, sizes, add-ons with prices
- [ ] Item photos (JPG, PNG or WebP, up to 5 MB each)
- [ ] Table names and number of seats
- [ ] Staff names and roles. Staff choose their own PINs; don't write PINs here
- [ ] Discount limits. Now set to cashier 10%, manager 25%

**For the café's website (Phase 7):**

- [ ] Logo and brand colours
- [ ] Photos of the café, food and team
- [ ] Short "about us" text
- [ ] Google Maps link and social media links
- [ ] Customer reviews you have permission to use

**For inventory (Phase 6):**

- [ ] Ingredient list with units (kg, litre, pieces)
- [ ] Recipe for each item, e.g. Latte = 18 g coffee + 200 ml milk
- [ ] Supplier names, phone numbers and usual prices
- [ ] Reorder level for each ingredient

## 5. Server and online services (your accounts)

| Service | Used for | What to collect |
| --- | --- | --- |
| Domain registrar | Web address, e.g. `yourdomain.com` | Domain bought, auto-renew on |
| Cloudflare (free plan) | DNS and protection | Account, domain added, API token limited to editing this domain's DNS |
| AWS Lightsail, Mumbai | The server: 2 vCPU, 4 GB RAM, 80 GB | AWS account with billing and two-step sign-in on, static IP, SSH key |
| AWS S3 (Mumbai) or Cloudflare R2 | Menu photos | Bucket name, access key ID, secret access key |
| Second storage bucket | Backups, kept with a different provider or region from the server | Bucket name, access key ID, secret access key |
| Resend or AWS SES | Staff invites, password resets, receipts | Account, domain verified, SMTP login, sender address e.g. `no-reply@yourdomain.com` |
| Sentry | Error reports | DSN for the API and for the dashboard |
| Better Stack or Uptime Kuma | Alert when the site is down | Account, phone number for alerts |
| GitHub | Code and automatic deployment | Private repository |

- [ ] Domain
- [ ] Cloudflare
- [ ] AWS Lightsail
- [ ] Photo storage
- [ ] Backup storage
- [ ] Email
- [ ] Sentry
- [ ] Uptime alerts
- [ ] GitHub

Passwords for the database and sign-in system are generated on the server during setup; you don't need to collect them. Keep a copy of the server's `SECRETS_ENCRYPTION_KEYS` in your password manager: without it, the cafés' stored Razorpay secrets can't be read. The plan estimates the server at about ₹2,000 a month. Check current prices for the others when signing up.

## 6. Hardware for the café

- [ ] Counter PC or tablet (a Windows PC is simplest for silent printing)
- [ ] 80 mm thermal receipt printer that supports ESC/POS
- [ ] Cash drawer that plugs into the receipt printer
- [ ] Kitchen tablet, or a second 80 mm printer for kitchen tickets
- [ ] USB scanner that reads QR codes (2D), not only barcodes
- [ ] TV or monitor with a browser for the pickup board
- [ ] Reliable internet, plus a mobile hotspot as backup
- [ ] UPS for the counter and router
- [ ] Spare paper rolls
- [ ] QZ Tray installed on the counter PC (<https://qz.io>), and a signing certificate for printing without a prompt each time

## 7. Legal pages

Have a lawyer check these before launch.

- [ ] Privacy policy (India's DPDP Act)
- [ ] Terms of service
- [ ] Refund and cancellation policy
- [ ] Wording that asks customers before saving their phone number
- [ ] Data agreement between you and the café

## 8. Later, not needed for the pilot

- [ ] Your own Razorpay account, to charge cafés a subscription (Phase 10)
- [ ] Your own business GST registration and details for those invoices (Phase 10)
- [ ] Delivery partner account, e.g. Shadowfax, Porter or Borzo (Phase 13, optional)
- [ ] Swiggy/Zomato integration partner, e.g. UrbanPiper (Phase 13, optional)

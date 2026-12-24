# Changelog

All notable changes to StewardPOS are recorded here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
this project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

### Changed

- Node 24 is now the version the Docker images, CI and releases use, and the minimum is Node 20 (Node 18 no longer worked with the libraries the backend ships). Docker installs: rebuild the images. Installs without Docker: run `npm ci` in `backend/` again after upgrading, because the SQLite library is native code. Existing SQLite database files open as they are. No migration.
- SMS is now opt-out for the app's informational texts (pickup ready, membership reminder, test): a number is texted unless it is recorded as opted out. The customer form box is now "Don't send this customer text messages" and is only saved when changed (API field `smsOptedOut` replaces `smsConsent`). Migrations 079 Postgres and 076 SQLite clear the opt-outs the old form made by saving with the box unticked (`sms_consent` rows with source `customer_form`); STOP replies (`twilio_stop`) are kept. A reply of NO now opts a number out like STOP, and every text gets " Reply STOP to opt out." appended unless it already says STOP.

### Added

- Text receipts: a "Text receipt" box on the post-sale receipt screen (when SMS is set up) texts a one-segment GSM-7 receipt (store name, date and time in the store zone, receipt number, item count, total, payment type) to a one-time phone number, with no consent record or customer created; donations of $250 or more must be emailed. New `POST /api/receipts/:id/text` and an editable sms `receipt` template. Twilio errors now read `Twilio: <message> (error <code>)`. See `docs/guides/email-sms.md`.
- Emailed receipts are now a designed HTML email (logo, store name, items, totals, payment, footer, address and contact details, brand colour) with a plain-text part, and show the sale time in the store's time zone with its abbreviation instead of the server's (a 10:30 PM New York sale no longer reads 3:30 AM). A receipt template a shop has edited keeps its wording, inside the same header and footer. See `docs/guides/email-sms.md`.
- Per-location days (T-78, migrations 078 Postgres and 075 SQLite): a sale now counts on the calendar day of its register's location time zone, falling back to the store zone; sales with no register or location (invoices, online, membership payments) use the store zone, and every report, export and the dashboard use the same rule, so per-location reports add up to the org-wide total. `locations.timezone` is now optional and NULL means "same as store"; the location screen offers "Same as store" as the default, can edit a location, and asks before changing the zone of a location with sales (its past days are re-counted in reports). The accounting journal and QuickBooks stay on the store zone, and the Reports and Accounting screens say that days can differ near midnight when locations are in different zones. **Release note:** every location left on the old UTC default (the migration sets those to "same as store") now follows the store zone, which changes its hourly and daily figures to the correct local ones; a location that really is on UTC can set it again. See `docs/guides/accounting.md`.
- Reports, report ranges, the dashboard, receipt, shift and audit filters, and exports now count days in the store's time zone (Settings), the same zone the journal uses, instead of UTC or the browser's zone; a 22:00 sale counts on its own local day in both databases, and the month, week, trending and returns exports bucket by store month, week and day (T-74). Daily buckets are computed in Node from the sale rows for SQLite and Postgres alike. Settings now refuses an unknown time zone and warns when a saved one is not recognised (reports then count in UTC); report screens wait for settings before asking; a report covers at most 366 days; a quote's valid-until date stays a UTC date. No migration. See `docs/guides/accounting.md`.
- The "Generated:" line on exported PDFs now shows the store-zone date and time with the zone name, and export file-name dates and the dates inside the orders and returns PDFs are store days, instead of UTC or the browser's zone (T-77). A blank or unknown zone is UTC. No backend change.
- The drawer close's tender breakdown now includes invoice payments and manual membership payments taken at the register (T-73), grouped by tender with the sales; expected cash is unchanged. Non-cash invoice payments are linked to the drawer from now on; earlier ones are not linked after the fact, so a drawer closed before this change lists its cash invoice payments (already linked) but not its card or other non-cash ones. No migration. See `docs/guides/payments.md`.
- One Zelle, and payment types everywhere money is taken (T-71, migrations 077 Postgres and 074 SQLite): the old Zelle switch and register button are gone; an org that had the switch on gets its Zelle payment type enabled, with the account mapping copied; payment types can also be used on pickup pay, invoice payments and manual membership payments (`invoice_payments` gains `tender_type_id` and `tender_name`, and invoice payments post to the type's journal source); legacy `zelle` payments still work and fold into the Zelle type's line in reports (payment types now group by type, not by name, via `tender_types.legacy_method`); payment types get a cashier note (`cashier_note`, which also receives the old Zelle destination); the pickup, invoice and membership forms use one row of buttons instead of a method select.
- A donation can be rung on its own, with no items or gift cards: register, quote, card charge, customer display, offline sales and inbound orders (T-72).
- Campaign (fundraiser) tagging on sales (T-70, migrations 076 Postgres and 073 SQLite): a per-org `campaigns` table (forced RLS) with name, dates, goal and active flag, an optional default per register, a picker on the payment screen, an admin retag (audited), a campaign report with CSV, `?campaignId=` on the sales summary and receipts search, an optional campaign column on the journal and QuickBooks, IIF and Xero exports, `campaign: { id, name }` on `order.created`, and `campaignId` on inbound orders; a campaign id from another org is refused like an unknown one. See `docs/guides/campaigns.md`.
- Configurable tenders (T-68): add your own payment types (Venmo, Cash App, checks) under Settings > Payments, each with an optional or required reference such as a confirmation or check number; the register offers them as buttons, receipts, the sales report, the drawer tender breakdown and the accounting journal and exports list each by name, and the reference is never sent in webhooks. New `tender_types` table with forced RLS and `payments.tender_type_id`/`tender_name` (Postgres 075, SQLite 072). See `docs/guides/payments.md`.
- Donation line at checkout (T-69, migrations 074 Postgres and 071 SQLite): an untaxed, undiscounted donation line (`donation: { amountCents }`, one per sale, `kind: "donation"` in order lines and the `order.created` webhook) with preset, round-up and custom amounts on the register, an admin cap, label and receipt note, off by default behind `features.donations`; excluded from item, margin and net sales reports, shown as its own total in the sales summary and drawer, refundable in full, and a new mappable accounting source `donation`. See `docs/guides/donations.md`.
- Hosted Add User (T-62f): on a hosted install the Add User dialog has no password field and its button reads "Send invite"; the result shows as "Invite sent to <email>", or as a message that stays until dismissed when the email did not send. `POST /api/admin/users` now also returns `inviteSent` inside `data`. Standalone is unchanged. No migration. See `docs/guides/user-accounts.md`.
- Account follow-ups (T-62e): a correct password for a deactivated account now answers 403 "This account is not active. Ask an administrator to reactivate it." (a wrong password, or an unknown email, still gets the same 401), and hosted admins can resend a pending invite with `POST /api/admin/users/:id/invite` and a **Resend invite** action on the Users screen. No migration. See `docs/guides/user-accounts.md`.
- Portfolio dashboard (T-63): `GET /api/portfolio` and a "My Organizations" admin page show every org a person works in with today's sales, open invoices and active members, each read under that org's own RLS and only where their role there allows reports; "Open" uses the org switcher hand-off. See `docs/guides/multi-tenant.md`.
- Org switching (T-62d, migrations 073 Postgres and 070 SQLite): `GET /api/auth/orgs`, `POST /api/auth/switch` and `POST /api/auth/handoff` move a person in several hosted orgs to another org's host through a one-time, 60-second, hashed hand-off code (`session_handoffs`), with an org switcher in the admin sidebar and a `/handoff` page; hidden and 404 on standalone. See `docs/guides/multi-tenant.md` and `docs/guides/user-accounts.md`.
- Customer display stream cap (T-53): a paired display holds at most two live streams per API instance; a third closes the oldest, so a display reconnecting after a network drop is never locked out. No migration. See `docs/guides/customer-display.md`.
- Offline phase 3 (T-43): the register header shows queued sales, the last sync time, a Sync now button and the refused sales with their reasons; the drawer cannot be closed while sales are unsynced (the Close button is disabled, and `POST /api/drawer/close` refuses with 409 `OFFLINE_SALES_PENDING` when `X-Offline-Queue` is a positive integer). End-to-end spec `e2e/offline.spec.ts`. No migration. See `docs/guides/offline.md`.
- Offline phase 2 (T-42, migrations 070 Postgres and 068 SQLite): sales rung up with no connection are queued on the till per organisation (cash and Zelle; card, store credit and loyalty refused; gift card only up to `offlineGiftCardCapCents`), survive logout, and are sent oldest first when the server is back; the server replays a repeated `idempotencyKey` to the first order, reprices every sale, and stores `offlinePriceDiffCents` (listed with `GET /api/orders?offlinePriceDiff=true`). A refused sale stays queued with its reason. See `docs/guides/offline.md`.
- Offline phase 1 (T-41): a production-only service worker keeps the register shell loadable with no network, the catalog and pricing settings are cached in IndexedDB per organisation and user (cleared on logout and org change), and the register header shows an Online/Offline indicator. Selling offline is T-42. See `docs/guides/offline.md`.
- Sign-in identities (T-62a, migrations 069 Postgres and 067 SQLite): a global `identities` table holds each person's sign-in email, password hash, lockout and forced-change state, and every existing user is linked to one. Only the system role can reach it: the migrator revokes the app role's access on every run and the server refuses to start if the app role holds any. Login still reads `users`; T-62b moves it. See `docs/plans/T-62-MULTI-ORG-DESIGN.md`.
- Sign-in on the identity (T-62b, migrations 071 Postgres and 069 SQLite): login, password change, invite accept and the password lockout now read and write the identity through named system-path functions, so one guesser gets one counter across every org. A password change, admin reset or lockout bumps the identity's session version and ends its older sessions at their next request (the changer gets a fresh token). Admins can set or unlock the password only for a person who works in no other org, and a linked user's email cannot be edited. The migration links users created since T-62a and copies their current password and lockout state into the identity, so a changed password does not revert. See `docs/guides/user-accounts.md`.
- Adding people to several organizations (T-62c, migration 072 Postgres; SQLite already keeps one org, so it needs none): `users.email` is unique per org, case-insensitively, and the `ON CONFLICT` inserts follow it. On a hosted org `POST /api/admin/users` now sends an invite instead of taking a password, and an invite for an address that already has a sign-in is accepted by entering that existing password, which links the org without changing it (a wrong password counts against the identity's lockout). Provisioning an `ownerEmail` that already has a sign-in sends the same invite instead of answering 409 `owner_email_taken`. See `docs/guides/multi-tenant.md` and `docs/guides/hosted-provisioning.md`.
- Accounting import formats (T-67): the Accounting screen has a Format picker and `GET /api/admin/accounting/journal.<format>` serves the journal as a QuickBooks Online journal entry CSV (`qbo`), a QuickBooks Desktop IIF file (`iif`) or a Xero manual journal CSV (`xero`); each balances per day. No migration. See `docs/guides/accounting-exports.md`.
- QuickBooks Online adapter (T-40, migration 067 Postgres / 065 SQLite): each shop enters the client id and secret of its own Intuit app in Admin > Accounting, connects its own QuickBooks company (signed single-use OAuth state, tokens encrypted with the credential key, never logged), and the app tests the connection and pre-fills the account mapping from the company chart of accounts. An hourly per-organization job posts yesterday as one journal entry (idempotent per day through the sync log, failures retried next run). See `docs/guides/quickbooks-setup.md`.
- First admin by one-time invite link (T-56, migrations 068 Postgres and 066 SQLite): hosted provisioning no longer emails a temporary password. It mails a link on the shop's own host that works once and expires after 72 hours (only its hash is stored), also returns it as `inviteUrl` so a failed mail is no longer a 502, and a replay before use replaces it. New `POST /api/auth/invite/accept` and an Accept invite page. An owner email already used in another org stays a 409 until T-62. See `docs/guides/hosted-provisioning.md`.
- Accounting port, account mapping and general journal CSV (T-39): Admin > Accounting maps each source (category revenue, tenders, tax by rate, tips, gift card liability, discounts, refunds, invoice payments) to an account and downloads a balanced daily journal; unmapped sources are flagged, never dropped. Migration 064 (Postgres) / 062 (SQLite). See `docs/guides/accounting.md`.
- Cancel and refund pickup orders (T-61, migrations 066 Postgres and 064 SQLite): `POST /api/pickup/orders/:id/cancel` cancels any order before pickup, restores stock, refunds a paid order to its original tender (card through the terminal for the captured amount, cash recorded), leaves externally paid orders to the sender (`order.status_changed` carries `refund`), voids pending card attempts, and is idempotent under repeats and concurrent cancels. See `docs/guides/pickup.md`.
- Card payment at pickup (T-60): an unpaid pickup order can be paid by card on the register's terminal through the same charge and outcome flow as the register; the order is marked paid only on an approved charge, once per charge, and Card is hidden when the register has no terminal. No migration. See `docs/guides/pickup.md`.
- Card on file form for memberships (T-64): Admin > Memberships gets Add card and Remove card on each member, using Stripe Elements loaded only when the dialog opens, so the card never touches this server; a Card on file badge shows on the row. The Stripe publishable key is set in Settings > Payments, and the CSP now allows js.stripe.com, hooks.stripe.com and api.stripe.com. See `docs/guides/memberships.md`.
- Membership credit tender at the register (T-65): the payment screen offers "Membership credit" for a member with credit left, capped at the lower of the balance and the amount due, split with cash or Zelle, and the badge balance refreshes after the sale. See `docs/guides/memberships.md`.
- Returns give back membership benefits (T-66, migrations 062 Postgres and 060 SQLite): a returned free item lowers the subscription's usage while its period is still current, and a refund of a sale paid with membership credit puts that credit back as a `refund` ledger row linked to the return. Both happen in one transaction, once per return. See `docs/guides/memberships.md`.
- Hosted tenant email and SMS (T-55, migrations 063 Postgres and 061 SQLite): each hosted shop picks, for email and SMS separately, the platform add-on, its own provider (SMTP, SendGrid, Mailgun, Postmark or Resend; its own Twilio account for SMS) or neither, in which case sending is unavailable and never routed through the platform. Platform sends use the fixed platform From with the shop's name and Reply-To and a daily cap (`PLATFORM_EMAIL_DAILY_CAP`, `PLATFORM_SMS_DAILY_CAP`). Document and receipt sends show "Email is not set up for this organization". Standalone installs are unchanged. See `docs/guides/email-sms.md`.
- Entitlement grace from the last sync (T-58): when the console cannot be reached (network error, timeout or 5xx), a shop whose last synced state was ACTIVE with no deadline stays ACTIVE for 30 days after the last sync, then `ENTITLEMENT_GRACE_DAYS` (default 14, 0 to 365) with an admin banner, then READ_ONLY (never REVOKED); with a console `expiresAt` it stays ACTIVE until then and is READ_ONLY after, with no extra grace. A successful sync always wins, and a definite 401, 403 or 404 gets no grace. Jobs follow the same rule, replacing the 15-minute cut-off from T-57 (the `maxStaleMs` option is removed). The console does not send `paid_through` yet. No migration. See `docs/PLATFORM.md`.
- Customer data in outbound webhooks is hardened (T-59, migrations 065 Postgres and 063 SQLite): `order.created` keeps the customer email, phone and a card summary, but the card is now only `card.brand`, `card.last4` and the processor reference (the raw `cardReceipt` and `cardAuthCode` are no longer sent); each subscription has an "include customer email and phone" switch (on for existing ones); a hosted store refuses `http://` endpoints that receive contact data, a standalone one gets a warning; and delivery history never stores a payload. The `Steward-Signature` header already carried `t=` and a rotation window, so no second header is needed. See `docs/guides/webhooks.md`.

- Card-on-file membership renewals (T-38, migrations 061 Postgres and 059 SQLite): a member can keep a Stripe card on file (only `cus_...` and `pm_...` references are stored) and the hourly renewal job charges each new invoice with a fixed idempotency key; a decline leaves the invoice to the usual reminders and past-due step. Stripe `payment_intent.succeeded` and `invoice.payment_failed` arrive on the per-org webhook URL. See `docs/guides/memberships.md`.
- Membership benefits at the register (T-37, migrations 060 Postgres and 058 SQLite): an active member gets the plan's percentage off before tax, free items up to a per-period limit (counted in the order's own transaction, so concurrent sales cannot exceed it) and prepaid credit granted once per renewed period and spent as a `membership_credit` tender. Plan benefits are edited in Admin > Memberships and the picked customer shows a plan badge at the register. See `docs/guides/memberships.md`.
- Memberships (T-36, migrations 059 Postgres and 057 SQLite): membership plans (month, quarter or year) and subscriptions with manual payment. An hourly per-organization job raises one invoice per period, exactly once however often it runs; reminders go out at -3, 0, +3 and +7 days in the store's time zone and the member becomes past due after the last. Pause, resume and cancel; recording payment goes through the normal invoice payment and returns a past-due member to active. Admin screen at Memberships, new `subscription.renewed`, `subscription.past_due` and `subscription.cancelled` webhook events. See `docs/guides/memberships.md`.
- Jobs can require an active subscription (T-57): `forEachOrg(name, fn, { requires: 'active' })` skips organizations that are read-only, revoked, or whose subscription cannot be read, and logs how many it skipped. For jobs that bill or post (renewals, card charges, QuickBooks); the membership renewal job now uses it, other existing jobs are unchanged.
- Hosted-mode guards (T-54): with `PLATFORM_ROOT_DOMAIN` set the backend refuses to start unless `TRUST_PROXY` is at least 1 (otherwise every shop shares one rate-limit and gift-card lockout bucket), and the legacy `/api/webhooks/<provider>` URL answers 404. Standalone installs are unchanged.
- **Per-store webhook URLs, upload folders and sweeps.** Each organization has its own inbound webhook URL (`/api/webhooks/<orgId>/<provider>`, shown in Admin > Webhooks), new uploads are kept under the organization's own folder, and the nightly jobs use each organization's own time zone and limits. Existing single-shop URLs and files keep working.
- Hosted provisioning (T-52): `POST /api/internal/provision`, authenticated by the console's service token, creates an organization with its default roles, settings and first administrator in one transaction, idempotent on the console's org id. With `PLATFORM_ROOT_DOMAIN` set, `{slug}-stewardpos.app.<root>` names the org and sign-in and session tokens are refused on another org's host; with `PLATFORM_CONSOLE_URL` set, the console's subscription state is enforced (read-only blocks writes, revoked blocks all). A register token with no org claim is refused when hosted. Standalone installs are unchanged. The provisioned administrator is emailed a temporary password and must change it at first sign-in (migration 058, `POST /api/auth/password`). Register, display and API-key credentials get the same host and subscription checks as sessions. See `docs/PLATFORM.md` and `docs/guides/hosted-provisioning.md`.
- Postgres enforces tenant isolation (migration 057, T-50): every table with `org_id` has row-level security enabled and forced with a `tenant_isolation` policy on `app.org_id`, `organizations` shows the app role only its own row, every such table has an `org_id`-leading index, and the server refuses to start if any tenant table is missing RLS, `FORCE` or the policy. See `docs/guides/multi-tenant.md`.
- Tenant schema on Postgres (migration 056, T-49): every tenant table now has `org_id NOT NULL` defaulting to the request's org (an insert with no org context fails), the 18 tables that lacked it gained it, role, category, discount, promo, return, store credit and gift card codes are unique per org, `settings` is one row per org, `webhook_events` is keyed by `(org_id, id)`, and API keys resolve to their own org. Invoices and purchase orders are written under the request's org rather than the default one. No policies yet. See `docs/guides/multi-tenant.md`.
- Every Postgres statement now runs in a transaction that sets `app.org_id` to the request's or job's organization (`services/orgContext.ts`, an async-local store, and a wrapper around the adapter's pool); a statement with no organization fails instead of guessing. Lookups made before the organization is known (login, API keys, register and display pairing and tokens, webhook delivery claims) go through `services/systemDb.ts` as the system role, so `DB_SYSTEM_USER` and `DB_SYSTEM_PASSWORD` are now needed at runtime on Postgres. Interval jobs run once per organization. A session token whose organization no longer matches its user is refused. No change on a single-organization install.
- Separate database roles on Postgres: migrations, the seeder and the demo reset run as an owner, the app connects as an unprivileged role that owns nothing and cannot alter the schema, and a third (system) role is created for later use. New variables `DB_OWNER_USER`, `DB_OWNER_PASSWORD`, `DB_SYSTEM_USER`, `DB_SYSTEM_PASSWORD`, and `DB_APP_PASSWORD`/`DB_SYSTEM_PASSWORD` in the Compose files; the backend refuses to start if the owner and app users match, and the running server drops the owner's credentials after migrating (the demo opts in with `DEMO_KEEP_OWNER_CREDENTIALS`). The setup wizard no longer accepts custom database host or credentials (it uses the server's `DB_*` variables, and `/api/setup/test-database` is removed), and it answers 503 instead of opening when the database cannot be read. Existing installs: see `docs/guides/upgrade.md`.
- `order.created` webhook data now also carries `orderId`, `source`, `externalSource`, `externalId`, `fulfillmentStatus`, `pickupCode`, `paid`, `customer.name` and `lines` (name, quantity, modifiers, note, line total) for kitchen displays and online stores. Additive: every existing field is unchanged. New guides: `docs/guides/kitchen-integration.md` and `docs/guides/ecommerce-adapters.md` (planned, not built).
- Register pickup screen (needs `features.pickup`): `/pickup` finds inbound orders by pickup code, name or phone digits (a shared code lists every match), moves them through server-checked fulfillment steps (audited, `pickup_ready` message when Ready), and takes normal tender for orders that arrived unpaid before they can be handed over (`/api/pickup/orders`, no migration). New `order.status_changed` webhook event. Receipts gain a source column and filter. See `docs/guides/pickup.md`.
- Inbound pickup orders (needs `features.pickup`): `POST /api/inbound/orders` takes an order from a web shop or delivery app using an API key with the new `orders:inbound` scope. The server prices every line from the catalog, stock moves through the normal checkout path, and a retry with the same `externalSource` and `externalId` returns the original order (migration 055, unique index). An amount the sender already charged is recorded as an external payment and flagged `priceMismatch` when it differs from the server total. See `docs/guides/inbound-orders.md`.
- Custom tip limit (needs `features.tips`): `config.tipCustomCap` is a percent of the pre-tax sale (`{ type: 'percent', bps }`, up to 50000), a fixed amount (`{ type: 'fixed', cents }`, up to 1000000) or `{ type: 'none' }`, set under Settings, Features. It applies to custom tips from the customer display and from register checkout alike, on the server. Absent keeps the old behaviour of 100% of the pre-tax sale, which before only the display enforced; checkout had no such limit.
- The customer display sale is stored in the database (migration 054, `display_states`) instead of API memory, so a restart no longer empties it and several API instances can serve displays.
- Customer-facing display (needs `features.customerDisplay`): a second screen paired to a register with its own revocable token, showing the server-priced sale over a live stream, and on touch screens a tip choice the server validates. Admin pairs, switches touch and revokes from Registers. See `docs/guides/customer-display.md`.
- Time clock screens (needs `features.timeClock`): clock in, clock out and breaks from the register lock screen with the PIN pad, an Admin Time Clock page with hours by person (weekly overtime), by event and volunteer, supervised edits with a reason, and a client-side CSV export that neutralises formula cells. See `docs/guides/time-clock.md`.
- Loyalty screens (feature `loyalty`): a Loyalty admin screen for the program rules and tiers (`/admin/loyalty`, `discounts.write`), points, tier and a Redeem box on the register once a customer is picked (internal provider only; the discount shown is the server's quote, and a lost race at checkout drops the redemption), a Loyalty points line in the cart, the customer sent with each sale so it earns, and a member id field on the customer form for the external provider. See `docs/guides/loyalty.md`.
- Purchase order and vendor screens, suggested purchase orders from low stock, purchase order PDF and email, and a margin by product report (no recorded cost shows as unknown).
- Loyalty port (feature `loyalty`, `providers.loyalty` of `internal`, `external` or `off`, migration 050): internal keeps a points ledger on the existing loyalty tables, earns on net sales (not tax, tips or gift cards sold), redeems points as a pre-tax discount the server prices, reverses earned points in proportion to refunds, and can expire idle balances (`loyaltyPointsExpireMonths`, check your local rules); external only stores the customer's `external_loyalty_id` and never writes points. Adds `/api/loyalty`, `loyalty` on orders, quotes and terminal charges, and `loyalty.earned` and `loyalty.redeemed` webhook events. See `docs/guides/loyalty.md`.
- Time clock API (off until `features.timeClock`): staff and volunteers clock in, clock out and take breaks with their PIN at a paired register (`/api/time-clock/clock-in|clock-out|break-start|break-end`), forgotten punches are closed automatically after `timeClockMaxShiftHours` (default 16) and flagged for review, `GET /api/time-clock/entries` returns hours per Monday-start store week with an overtime flag from `overtimeHoursPerWeek` (null = off), and a manager corrects a punch with a reason and a supervisor PIN (`PATCH /api/time-clock/entries/:id`, new `timeclock` permission: read for everyone's hours, write for edits; anyone can read their own). Emits `timeclock.clocked_in` and `timeclock.clocked_out`. Migration 051.
- Vendors, purchase orders and receiving API (`/api/vendors`, `/api/purchase-orders`, `inventory` permission, migration 052): gap-free `PO-000123` numbers, draft/sent/partly received/received/closed/cancelled statuses, partial receiving that adds stock and records the variant's last cost in one transaction and cannot over-receive under concurrency, and `purchase_order.sent` and `purchase_order.received` webhook events. See `docs/guides/purchase-orders.md`.
- Quotes and invoices as one flow in the admin and at the counter: send a quote or invoice and download its PDF with the email outcome shown, convert a quote to an invoice with an optional deposit request, pay an accepted quote now at the register (its products load into the cart and the server prices them again, the quote is completed after the sale), an Invoices screen (`/admin/invoices`, `services.read`) with status filter, paging, lines, payments, balance due, record payment and void, and a "Pay an invoice" panel on the Services counter that finds an invoice by `INV-000123` or its integer and counts cash in the open drawer. `GET /api/invoices` takes `?number=`. See `docs/guides/quotes-invoices.md`.
- Invoice and quote PDFs and email: `GET /api/invoices/:id/pdf` and `GET /api/quotes/:id/pdf`, `POST /api/invoices/:id/send` and `POST /api/quotes/:id/send` (the PDF attached through the `invoice` and `quote` templates; a draft becomes sent only when the email was actually sent, otherwise the email status is returned), email attachments for the SMTP, Resend and console adapters, and a receivables aging report (`GET /api/reports/ar-aging`, current and 1-30, 31-60, 61-90 and over 90 days past due, per customer) with a Receivables tab in admin reports. Adds the `pdfkit` dependency. See `docs/guides/quotes-invoices.md`.
- Invoices API (`/api/invoices`, `services` permission, migration 049): gap-free numbers (`INV-000123`) under concurrency, convert a quote once at its frozen server-priced figures (with a deposit request that records no payment) or price a standalone invoice on the server, cash, card, Zelle and other payments that can never exceed the balance, void only before any payment, a daily overdue job, cash at a register counted in expected drawer cash, and `invoice.created`, `invoice.paid`, `invoice.voided` and `quote.accepted` webhook events. Store credit and gift cards cannot yet pay an invoice. See `docs/guides/quotes-invoices.md`.
- Gift card screens and liability report (feature `giftCards`): sell preset or custom cards, check a balance, reload and void (managers), and use a gift card as a tender in the checkout and card-terminal paths on the register; admin list with last four, balance, status and ledger history (`discounts.read`); a liability report (outstanding at the range end plus issued, reloaded, redeemed, voided, expired and adjusted); `giftCardPresetsCents` setting; refund to gift card in the returns screens; and the `gift_card` email template sent on sale without storing or logging the code. See `docs/guides/gift-cards.md`.
- Gift cards at checkout (feature `giftCards`): pay with a card in full or in part and split it with cash or card, redeemed inside the order transaction so a shortfall rolls the whole sale back; a card terminal charge is reduced by the gift card's share and the card is redeemed once, by the order; sell a card as a cart line that is never taxed or discounted and is kept out of net sales and top products (migration 047), with the code returned once; refund a return back onto the card; lookup, issue, reload and void routes under `/api/gift-cards` (issue, reload and void need `discounts.write`, all audited); and a 5-bad-codes-in-15-minutes lockout by register and IP on lookup and checkout. See `docs/guides/gift-cards.md`.
- Gift card ledger (feature `giftCards`, off by default): a signed cents ledger per card with no stored balance, 16-character codes with a check character that are stored only as a hash and last four, issue, reload, void (only before any redemption), optional expiry (`giftCardExpiryMonths`, regulated in many states) with an hourly sweep, row-locked redemption that cannot overdraw on Postgres or SQLite, audit entries, and `gift_card.issued`, `gift_card.redeemed` and `gift_card.voided` webhook events (migration 046). No routes or screens yet. See `docs/guides/gift-cards.md`.
- Open-price items for yard sales: a product can be marked open price and rung at a cashier-keyed amount on registers an admin marks "allow manual prices" (feature `openPrice`, off by default), with an amount pad, store and product bounds, an audit entry per sale, and a quick-keys favorites grid with an admin editor. The server honors `openPriceCents` only when the feature, register, product and bounds all allow it. See `docs/guides/yard-sale.md`.
- Generic variant option sets: a product can define its own option types (Flavor, Material, ...) in addition to Size and Color. The variant API accepts `options: [{ type, value }]` alongside `size`/`color`, the POS variant picker renders every option type in order, and existing size/color variants are backfilled by migration 045. `size`/`color` stay in sync for older readers.
- Tax setup data model and admin API: jurisdictions, rates (basis points) and classes, with the existing default tax rate migrated into one rate so totals do not change. See `docs/guides/tax.md`.
- Tax engine: checkout and quotes now price tax through tax classes and rates (exclusive or inclusive, rounded per line or per order), record a per-rate breakdown in `order_tax_lines`, and fall back to the single default tax rate when no Standard class exists, so existing totals do not change. Check your local tax rules.
- Tips: optional tip step at checkout (feature `tips`, off by default) with configurable percentage presets and custom amounts. The tip is never taxed, is stored in `orders.tip_cents`, appears on its own receipt line, counts in cash drawer expected cash, and is reported separately from net sales. See `docs/guides/tips.md`.
- Tax screen (Admin > Tax) for jurisdictions, rates and classes, a Tax class picker on products, tax-exempt sales with a stored certificate (feature switch "Tax exemption at sale"), one tax line per rate on receipts, a tax-by-rate report, and a register total that now comes from the server quote. The interim default-rate sync in Settings is removed. Check your local tax rules.
- Refunds now reverse the tax and tip actually charged: each line's tax is stored at the sale and a return refunds that line's share (the last unit takes the rounding remainder), the tip is refunded in proportion to the value returned, and a return writes negative `order_tax_lines` rows so the tax-by-rate report nets it. Orders sold before this keep the old apportioned-tax refund. See `docs/guides/tax.md` and `docs/guides/tips.md`.
- Modifier groups and options (admin API under `/api/admin/modifiers`, `inventory` permission): per-product bindings with min/max/required overrides, sold-out options and products, and server-priced option deltas that are taxed and discounted with the line. Cart lines accept `modifierOptionIds`; the chosen options are snapshotted on the order line and returned with the order. Line notes are limited to 200 characters.
- Modifier picker on the register (required, min/max, sold-out and default options, a 200 character note per line), options and notes on the cart and receipt, the Admin > Modifiers screen, and group binding plus a sold-out switch on the product form. The catalog list now carries `hasModifiers`. See `docs/guides/modifiers.md`.
- Feature switches and provider settings (all off by default) with a Features tab in Settings.
- Email provider (SMTP or Resend) chosen in Settings with a test send, and a Messages page logging every send attempt.
- Editable message templates with per-message on/off switches (Admin > Templates); the receipt resend uses them.
- SMS (Twilio or HTTP gateway) with consent tracking, STOP/START handling, quiet hours and a test send.
- Transactional outbox and signed webhook delivery with retries (`order.created`, `order.refunded`, `customer.created`).
- Webhooks admin screen with secret rotation (old secret valid 24 h), a delivery log with redeliver, and an SSRF guard that refuses private addresses unless allow-listed.

### Changed

- Backend upgrades (T-76): ESLint 8 to 10 with the `typescript-eslint` package (same rules and severities), and multer 1.4 to 2.5; the full backend `npm audit` (dev dependencies included) is clean. A malformed multipart upload (truncated body, no boundary) now answers 400 instead of 500. Upload limits and accepted types are unchanged.
- Dependency audit (T-75): the `dompurify` override moves to `^3.5.0` (3.5.1), clearing GHSA-hrxw-jjj6-2g2j and GHSA-qm7q-q8h9-jg8q (jspdf only; PDFs unchanged). The CI "Dependency audit" job now blocks, but only when a PR changes dependency files, and only for production dependencies; a weekly workflow runs the full audit and opens an issue (see SECURITY.md).
- **Quotes are priced by the server, through the register's pricing.** `POST`/`PUT /api/quotes` now take lines as `{ serviceId | productId, variantId?, modifierOptionIds?, notes?, quantity }` and ignore any client `unitPrice`, `lineTotal`, `subtotal`, `taxTotal` or `total`; prices come from the service or product catalog and tax from the tax settings, over products and services in one pass, so a quote totals the same as the same cart at the register. Quotes now accept product lines (migration 048). Open prices and gift cards are refused on a quote, free-text lines with no service or product are no longer accepted, and changing a quote's lines reprices them while other edits keep the stored totals. Check your local tax rules.
- **Catalog, order and payment money is stored as integer cents** (migration 035: `products`, `product_variants`, `services`, `orders`, `order_items`, `payments` get `*_cents` columns; existing values are converted in place). The HTTP API still sends and receives dollars.
- **Quote, discount, promo, employee-discount, loyalty and customer-archive money is stored as integer cents** (migration 037; `discount_value` becomes `discount_value_scaled`, basis points for percentage rows and cents for fixed rows). The HTTP API still sends and receives dollars.
- **Returns, store credit and drawer money is stored as integer cents** (migration 036: `returns`, `return_items`, `refund_transactions`, `store_credits`, `cash_drawer_sessions`, `organizations.drawer_variance_threshold`). Existing values are converted in place; the HTTP API still sends and receives dollars. Drawer expected cash, variance and store credit redemption are computed in cents.
- **Inbound webhooks go through a provider registry.** `POST /api/webhooks/:provider`
  verifies, deduplicates and dispatches to a registered handler; Stripe is the first,
  with no change in behavior.
- **The receipt dialog no longer pretends to send.** Email now goes through the server and says so when email is not set up; the SMS option is removed until SMS sending exists.
- **Object storage is now Versity S3 Gateway instead of MinIO.** MinIO stopped
  publishing images anyone can pull: `quay.io/minio/*` and Docker Hub's
  `minio/minio` both answer 401, so a fresh install could not start and CI's
  E2E job failed before running a test. The `s3` service
  (`versity/versitygw:v1.9.0`, Apache-2.0) runs on your own hardware like
  MinIO did, opens only the S3 API port, and refuses to start without
  credentials. Objects are plain files under `/data/<bucket>/` on the `s3_data`
  volume. `s3-createbucket` replaces `minio-createbucket` and needs no client
  image. The backend now waits for `s3` to be healthy, so
  `STORAGE_ADAPTER=s3` no longer races it at startup.

  **Upgrading:** rename `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD` in `.env` to
  `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY`. If you set
  `S3_ENDPOINT=http://minio:9000`, change it to `http://s3:7070` or remove it.
  Installs on the default `STORAGE_ADAPTER=localstorage` have nothing in object
  storage and need nothing else. With `STORAGE_ADAPTER=s3`, copy objects across
  before switching, for example
  `rclone copy minio:stewardpos s3new:stewardpos` while the old container still
  runs from its cached image. The old `minio_data` volume is left in place
  until you remove it.

### Changed

- SMS is now opt-out for the app's informational texts (pickup ready, membership reminder, test): a number is texted unless it is recorded as opted out. The customer form box is now "Don't send this customer text messages" and is only saved when changed (API field `smsOptedOut` replaces `smsConsent`). Migrations 079 Postgres and 076 SQLite clear the opt-outs the old form made by saving with the box unticked (`sms_consent` rows with source `customer_form`); STOP replies (`twilio_stop`) are kept.

### Added

- Both inventory screens can now edit a product's variants — size, colour, price
  delta, stock count, and an active toggle — with an **Add variant** control.
  Admin → Inventory Management also gets a **New** button beside the category
  picker that creates a managed category, so a new one no longer has to be
  introduced by a CSV import or the register-side screen.

### Fixed

- Hosted installs: a console that hangs, or stops partway through an answer, no longer holds up every request. Each request to the console is cut off after 5 seconds (one refresh can take up to three), and after a failure the console is not asked again for 30 seconds.
- Resetting the demo database now also removes paired customer displays and their stored sales and closes open display streams.
- Saving Settings no longer drops config keys the screen does not edit (tip presets, gift card presets, open-price bounds and the like).
- **Archiving or permanently deleting a customer no longer fails when they have a loyalty account, returns, store credit or discount usage.** Those rows pointed at the customer and blocked the delete. Archiving now keeps returns, store credit and discount usage as unlinked ledger rows, like orders, and removes the loyalty account; permanent delete removes the loyalty account and discount usage too.
- **The unreconciled-payments list could miss a charge from the last millisecond.** On Postgres the cutoff is now computed by the database, so a charge authorized just before the check is listed.
- **Editing a variant on either inventory screen silently discarded the change.**
  Product update does not touch variants — they are a sub-resource — so a
  corrected stock count, a disabled size, or a new colour was shown in the form,
  accepted on Save, and never sent. Saves now diff the variant list and issue
  the matching `POST`/`PUT`/`DELETE /api/products/:id/variants` calls, and never
  remove a product's last variant (which the server rejects anyway).
- First-run setup wizard no longer dead-ends on a containerised deployment. When
  the backend is already connected to a migrated database (a Docker Compose
  stack, for example), the wizard skips the database-configuration step and only
  asks for an admin account, and `POST /api/setup/complete` no longer probes a
  connection the operator never supplied — the previous behaviour built a
  `pg.Pool` from empty fields, fell back to `localhost`, and returned
  `400 Database connection failed` against a database that was healthy one
  service away. Demo mode is fixed the same way.

---

## [1.0.0] — 2026-08-25

Two feature plans and a cleanup pass on top of the release candidate.

**What 1.0.0 does not mean.** Two items on the go-live checklist in
[`docs/masterplan/phase-9-golive.md`](docs/masterplan/phase-9-golive.md) have
still never been verified, and neither can be verified without hardware:

- **A card sale has never been run against a real reader.** The Stripe Terminal
  path is written end to end — a real PaymentIntent, the reader driven through
  `processPaymentIntent`, every status mapped, and an order created only on
  approval, so a decline provably creates none. What has not happened is a run
  against real credentials with a reader attached. Card is off by default. Cash
  is the tender to rely on.
- **No install has been done on a clean VPS.** The
  [guide](docs/guides/install-vps.md) is complete and the stack validates, but
  nobody has followed it start to finish on a fresh server.

Everything else on that checklist passes and is covered by tests. Treat this as
a first stable release of the parts a shop uses every day — the money path,
inventory, returns, registers, reporting — with card payments and the install
path still wanting a real-world run.

### Changed

- SMS is now opt-out for the app's informational texts (pickup ready, membership reminder, test): a number is texted unless it is recorded as opted out. The customer form box is now "Don't send this customer text messages" and is only saved when changed (API field `smsOptedOut` replaces `smsConsent`). Migrations 079 Postgres and 076 SQLite clear the opt-outs the old form made by saving with the box unticked (`sms_consent` rows with source `customer_form`); STOP replies (`twilio_stop`) are kept.

### Added

**Registers, locations and the estate**

- Locations are a real entity, not a text field on an order. Registers belong to
  one, are numbered per location, and carry a type and a `has_cash_drawer` flag
  as two independent axes rather than one conflated "is it a till".
- Every sale, return, drawer session and no-sale is stamped with the register it
  happened on and the cashier who was on shift at the time — not whoever is
  signed in when a report is run later.
- A register is a paired device. An admin issues a pairing code, the terminal
  redeems it once at `/pair` for a device token, and heartbeats every 60s so the
  estate view can show online, idle or offline. Revoking a register destroys the
  credential, ends any open shift, and refuses to leave a drawer open without an
  explicit force.
- A register can be retired but never deleted once it has sales.
- Per-register card reader binding, replacing a single store-wide device id.
- Reporting by register, cashier and location; drawer variance per register,
  no-sale counts, hourly breakdowns, and a web-versus-drawer split derived from
  the register's own capabilities. All of it filterable, and present in exports.
- Admin → Registers, Admin → Overrides and Admin → Shifts.

**PIN sign-on and till sessions**

- A cashier signs on to a till with a six-digit PIN, which opens a *shift* and a
  scoped till session — never a password form and never a full JWT. PINs are
  stored bcrypt-hashed, are unique per org among active users, lock after five
  failures, and are redacted from every audit snapshot and every user endpoint.
- The register is gated on the terminal being enrolled rather than on somebody
  being logged in, with a non-dismissible lock screen and an idle timeout that
  ends the shift.
- Manager override: a supervisor PIN authorises one named action for ninety
  seconds without disturbing the cashier's shift. Single-use, action-matched,
  logged with approver and both values. Discount approvals route through the
  `requires_approval` / `approval_threshold` columns that had been dormant since
  migration 004 rather than through a second approval concept.
- An admin can assume a register from Admin → Registers without a device
  credential, with a banner naming whose till they are acting on, and can clear
  a PIN lockout from the cashier's row instead of waiting it out.

**Object storage**

- `STORAGE_ADAPTER=s3` now works, against Amazon S3 or the MinIO container in
  the Compose stack. Uploads keep their `/uploads/...` paths under either
  adapter, so switching does not invalidate URLs already stored against settings
  and products, and the bucket need not be public.

### Fixed

- **The audit trail silently discarded every action a till ever took.**
  `audit_logs.user_id` was `NOT NULL`, so any write without a user — every till
  session, every API key — was dropped. A mocked adapter had hidden it.
- **Revoking a register did not end its shift**, so the old token kept working.
- **A rejected PIN, an ending shift, and an ended assumed session** each sent the
  operator to `/login` — a screen a till-only user cannot use.
- **PIN attempts were throttled shop-wide rather than per register**, so one
  terminal's fat-fingering locked out every other till in the building.
- **The pairing screen asked for a code and linked nowhere.**
- Exports reported success over a file that was never written.
- CORS refused the register headers the client attaches to every request, which
  broke sign-in itself for any origin not proxied alongside the API.
- Timestamps are pinned to UTC end to end; `node-postgres` was parsing bare
  `TIMESTAMP` values in the process timezone.
- Product variants had no `ORDER BY`, so they reshuffled between reads.

### Changed

- **Catalog, order and payment money is stored as integer cents** (migration 035: `products`, `product_variants`, `services`, `orders`, `order_items`, `payments` get `*_cents` columns; existing values are converted in place). The HTTP API still sends and receives dollars. Returns, store credit, drawer, quotes and discounts stay DECIMAL for now.
- **One auth gate in front of the admin console, not two.** Every admin page had
  wrapped itself in a second, role-based guard on top of the route's
  permission-based one. On the API Keys page the two disagreed, and the page was
  unreachable for exactly the role that had been granted it.
- **Invalidating the session now reaches every cache.** A permission or role
  change mid-session had kept gating the UI on whatever was loaded at sign-in.
- `GET /api/health/db` checks the database and the upload store instead of
  answering `healthy` unconditionally. It answers 503 naming which is down, and
  keeps the reason in the log — it is unauthenticated so a load balancer can
  poll it.
- `BCRYPT_ROUNDS` is honoured. It was documented and ignored, hardcoded in five
  places.

### Removed

- Fifty files nothing imported: twenty-two shadcn components, dead config,
  duplicate deploy scripts, two orphan password-reset scripts, and two of the
  three lockfiles. Twenty-seven packages went with them.
- `STORAGE_ADAPTER=azure` and the entire SMS configuration block. Neither had an
  implementation; both validated and then did nothing.

---

## [1.0.0-rc.1] — 2026-08-17

The first release candidate. StewardPOS began as an AI-scaffolded prototype in
which a great deal existed and very little worked; this is the end of a nine-phase
plan (`docs/masterplan/`) to make it a thing a shop can actually run.

**It is a release candidate rather than 1.0.0 because two go-live checks cannot
yet pass** — see [Not in this release](#not-in-this-release). Everything else on
that checklist does.

### The money path

- **The server prices every sale.** The register sends intents — product, variant,
  quantity, a requested discount — and the server looks up prices, applies tax and
  discount rules, and computes every total. A client-supplied price is ignored.
  Before this, the API stored whatever it was sent, so anyone able to shape a
  request could buy a $40 item for a penny.
- **Integer cents throughout.** Floating-point dollars do not survive the
  arithmetic a receipt needs; totals convert to dollars only at the storage and
  serialization boundary.
- **Orders are transactional.** The order, its items, its payments and the stock
  decrement commit together or not at all. Stock is decremented conditionally
  (`WHERE stock >= n`), so two registers selling the last unit cannot both succeed.
- **Cash, change and drawer sessions**, with expected-versus-counted variance.
- **Split tender** — cash plus card, or store credit topped up with cash — recorded
  per payment rather than as a single method on the order.
- **Returns and refunds**, repriced from the original order, with restock gated on
  approval, and store credit issuable and spendable.
- **Discounts and promo codes** validated server-side across all four sources,
  with limits and approval thresholds enforced.

### Reporting

- Five endpoints (`/api/reports/*`) that aggregate in SQL: sales summary, daily
  series, top products, tender split and refunds by reason.
- Exports to PDF, Excel and CSV built from the same payload the screen renders,
  so the paper and the screen cannot disagree.

### Catalog, customers and admin

- Products with variants, images, barcode lookup, search, filtering and paging;
  CSV import and export; low stock as a store setting.
- Customers, with archival that does not destroy trading history.
- Store branding — colour, logo, favicon, receipt header and footer — applied
  across the app and onto receipts.
- An audit log filterable by user, entity, action and date, showing what changed
  field by field.
- API keys: hashed at rest, shown once, scoped, revocable, and unable to manage
  other keys.

### Security and operations

- JWT authentication with role-based permissions enforced on **every** protected
  route, checked against the database on each request rather than trusted from
  the token.
- Rate limiting per client address, with a separate budget for failed sign-ins.
- A production Docker Compose stack with Caddy terminating TLS and automatic
  certificates; only the proxy publishes ports.
- **The backend refuses to start in production on the placeholder secrets this
  repository ships.**
- Migrations run on start and a failure is fatal, rather than serving against a
  schema the code does not match.
- Scripted backup and restore, both tested against a real stack.
- Bounded log rotation.

### Not in this release

- **Card payments are simulated.** The Stripe Terminal integration (P3-T5) is
  unwired: it needs real credentials and hardware to verify, and was not written
  blind. Cash and manual tender work. The Square, Clover, Verifone and Dejavoo
  adapters compile but are flagged off for the same reason.
- **No install has been verified on a real VPS.** The guide is complete, the
  compose file and Caddyfile validate, and every failure path is covered by
  tests — but nobody has yet followed it start to finish on a clean server.
- **Multi-tenant is a foundation, not a feature.** `org_id` exists on twenty
  tables and on every authenticated request; **no query filters on it**.
- **Day bucketing follows the database server's timezone** (UTC in every shipped
  image). A store several hours behind UTC will see an evening sale counted
  against the following day.
- **Deferred by decision**, not omission: Services & Quotes, full CRM and
  loyalty, SSO, SMS, offline/PWA, and multi-tenant SaaS. The reasoning is in the
  backlog at the end of `docs/masterplan/phase-9-golive.md`.

### Promoting this to 1.0.0

Two things, and then it is a tag:

1. A card sale completed end to end against real Stripe Terminal hardware in test
   mode, with a decline creating no order.
2. A fresh VPS taken to a working HTTPS install by following
   `docs/guides/install-vps.md` and nothing else.

---

## Before 1.0.0-rc.1

This project has no released history. Everything above is the first release.

The development that produced it is recorded phase by phase in
`docs/masterplan/`, where each file carries completion notes describing what was
built, what it broke, and what was deliberately left undone. That is a more
useful record than a reconstructed changelog would be — several of the entries
above exist because a phase found the previous one had not actually worked.

A prior version of this file listed in-progress development as though it were
released. It has been replaced.

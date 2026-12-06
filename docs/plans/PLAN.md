# StewardPOS v1.1 plan

Inputs: [REQUIREMENTS.md](./REQUIREMENTS.md), [STANDARDS.md](./STANDARDS.md), [tasks/](./tasks/). Executors: `.claude/agents/sp-sonnet.md`, `sp-haiku.md`.

## Order

Foundations first, as hinted. Changes: T-08 (ReceiptDialog fakes "sent") goes first because it is a live bug; tips join tax because refunds (T-13) need both; invoices precede memberships because renewals create invoices; offline last. Migration numbers in tasks are provisional and taken at merge time (STANDARDS 6).

## Phases (-> is sequential, {} parallel)

1. Foundations: {T-01, T-04, T-08, T-09} -> {T-02, T-05} -> {T-03, T-06, T-07}
1b. Money to cents: T-44 -> {T-45, T-46}. Runs alone: it touches both adapters everywhere, so nothing else merges meanwhile.
2. Tax and tips: T-10 -> T-11 -> {T-12, T-14} -> T-13
3. Modifiers: {T-15, T-17, T-18} -> T-16
4. Gift cards: T-19 -> T-20 -> T-21
5. Documents: T-22 -> T-23 -> {T-24, T-25}
6-8. Loyalty T-26 -> T-27; time clock T-28 -> T-29; POs T-30 -> T-31 (these three phases can run together)
9. Customer display: T-32
10. Pickup and kitchen: T-33 -> {T-34, T-35}
11. Memberships: T-36 -> {T-37, T-38}
12. Accounting: T-39 -> {T-40, T-67}
13. Offline: T-41 -> T-42 -> T-43
14. Tenancy follow-ups (after T-51 and T-52 merge): {T-53, T-54, T-57, T-58} -> T-55 -> T-56 -> T-62 -> T-63. T-57 goes before T-36, T-38 and T-40.
15. Owner-decision follow-ups (run alongside 12-14): {T-59, T-60, T-64, T-65, T-66} -> T-61
16. Checkout for nonprofits (owner choice 2026-12-04): {T-68, T-69} -> T-70. T-68 and T-69 touch different parts of checkout and can run together; T-70 tags donations, so it follows T-69.
16b. Owner follow-ups to phase 16 (2026-12-04, merged): {T-71, T-72} -> T-73.
17. Store days and a clean audit (owner choice 2026-12-05): {T-74, T-75}. Different files, run together. T-76 (backend ESLint 10 and multer 2) follows T-75.
18. Store-day leftovers and per-location days (owner choice 2026-12-05): {T-77, T-78}. T-77 is frontend exports only; T-78 merges after it if both touch the same export files.

## Tasks

Diff: S under 150 lines, M 150-400, L 400-600. Only two haiku tasks: nearly every task adds a business rule, and docs, CHANGELOG and tests ship inside each task instead of as separate haiku tasks that would reload the same context.

| ID | Title | Tier | Diff | Depends on | Opus review |
|---|---|---|---|---|---|
| T-01 | Feature switches and provider settings | sonnet | M | - | N |
| T-02 | Outbox, job runner, signed delivery | sonnet | L | T-01, T-09 | Y |
| T-03 | Webhook screen, SSRF guard, delivery log | sonnet | L | T-02 | Y |
| T-04 | Inbound callback framework (Stripe first) | sonnet | M | - | Y |
| T-05 | Email providers in Settings, message log | sonnet | M | T-01 | N |
| T-06 | SMS port, consent, STOP, quiet hours | sonnet | L | T-04, T-05 | N |
| T-07 | Message templates | sonnet | M | T-05 | N |
| T-08 | ReceiptDialog uses real send results | sonnet | S | - | N |
| T-09 | Sibling HTTP client and stub sibling | haiku | S | - | N |
| T-10 | Tax schema, migrate today's rate | sonnet | M | T-01, T-44 | Y |
| T-11 | Tax engine in pricing | sonnet | L | T-10 | Y |
| T-12 | Exemption, receipt tax lines, report, screen | sonnet | L | T-11 | Y |
| T-13 | Proportional tax and tip refunds | sonnet | M | T-11, T-14, T-45 | Y |
| T-14 | Tips | sonnet | M | T-01 | Y |
| T-15 | Modifier groups, server pricing | sonnet | L | T-01 | Y |
| T-16 | Modifier picker, notes, admin | sonnet | M | T-15 | N |
| T-17 | Open price on yard-sale registers, quick keys | sonnet | M | T-01, T-44 | Y |
| T-18 | Generic variant option sets | sonnet | M | - | N |
| T-19 | Gift-card ledger and codes | sonnet | M | T-01, T-11, T-45 | Y |
| T-20 | Gift card as tender, lockout | sonnet | M | T-19 | Y |
| T-21 | Gift-card screens, liability report | sonnet | M | T-20, T-07 | N |
| T-22 | Shared document pricing | sonnet | M | T-11, T-46 | Y |
| T-23 | Invoices, payments, deposits | sonnet | L | T-22, T-02 | Y |
| T-24 | Quote to invoice flow screens | sonnet | L | T-23 | N |
| T-25 | PDF, email, AR aging | sonnet | M | T-23, T-07 | N |
| T-26 | Loyalty port | sonnet | M | T-01, T-11 | Y |
| T-27 | Loyalty screens | sonnet | S | T-26 | N |
| T-28 | Time clock service and permissions | sonnet | M | T-01 | Y |
| T-29 | Time clock screens, CSV | sonnet | M | T-28 | N |
| T-30 | Vendors, POs, receiving | sonnet | L | T-02 | N |
| T-31 | PO screens, suggested PO, margin | sonnet | L | T-30, T-25 | N |
| T-32 | Customer-facing display | sonnet | L | T-01, T-14 | Y |
| T-33 | Inbound order endpoint | sonnet | M | T-02, T-11 | Y |
| T-34 | Pickup screen | sonnet | M | T-33, T-07 | N |
| T-35 | order.created shape, kitchen and e-commerce notes | haiku | S | T-02 | N |
| T-36 | Memberships, renewal job (manual pay) | sonnet | L | T-23, T-05, T-55, T-57 | Y |
| T-37 | Membership benefits at the register | sonnet | M | T-36 | Y |
| T-38 | Card renewals via RecurringPort (Stripe) | sonnet | M | T-36, T-04, T-51, T-57 | Y |
| T-39 | Accounting port, mapping, journal CSV | sonnet | L | T-13, T-14, T-21, T-23 | Y |
| T-40 | QuickBooks Online adapter | sonnet | L | T-39, T-51, T-52, T-57 | Y |
| T-41 | Offline 1: PWA shell, catalog cache | sonnet | M | T-01 | Y |
| T-42 | Offline 2: queued sales, re-pricing | sonnet | L | T-41 | Y |
| T-43 | Offline 3: sync state, close gate, e2e | sonnet | M | T-42 | Y |
| T-44 | Money to cents: catalog, orders, payments | sonnet | L | - | Y |
| T-45 | Money to cents: returns, store credit, drawer | sonnet | M | T-44 | Y |
| T-46 | Money to cents: quotes, discounts, archive | sonnet | M | T-44 | Y |
| T-53 | Display stream cap and access re-check | sonnet | S | T-52 | Y |
| T-54 | Hosted guards: TRUST_PROXY, legacy webhook path | sonnet | S | T-51, T-52 | Y |
| T-55 | Tenant email and SMS when hosted: add-on or own provider | sonnet | M | T-52 | Y |
| T-56 | First admin by one-time invite link | sonnet | M | T-52, T-55 | Y |
| T-57 | Jobs honour the org's entitlement | sonnet | S | T-52 | Y |
| T-58 | Entitlement grace from the last sync | sonnet | S | T-52, T-57 | Y |
| T-59 | Harden customer data in outbound webhooks | sonnet | M | T-35 | Y |
| T-60 | Card payment at pickup | sonnet | M | T-34 | Y |
| T-61 | Cancel and refund pickup orders | sonnet | M | T-34, T-60 | Y |
| T-62 | One person, several organizations (design first: [design](./T-62-MULTI-ORG-DESIGN.md)) | opus, sonnet | L | T-56 | Y |
| T-63 | Portfolio dashboard across organizations | sonnet | M | T-62 | Y |
| T-64 | Card on file form for memberships | sonnet | M | T-38 | Y |
| T-65 | Membership credit at the register | sonnet | S | T-37 | Y |
| T-66 | Returns give back membership benefits | sonnet | M | T-37 | Y |
| T-67 | Accounting import formats (QBO, IIF, Xero) | sonnet | M | T-39 | Y |
| T-68 | Configurable tenders and payment references | sonnet | L | T-39 | Y |
| T-69 | Donation line at checkout | sonnet | M | T-11, T-39 | Y |
| T-70 | Fundraiser and campaign tagging on sales | sonnet | L | T-69 | Y |
| T-71 | One Zelle; payment types on pickup, invoice and membership payments | sonnet | L | T-68 | Y |
| T-72 | Donation-only sales | sonnet | S | T-69 | Y |
| T-73 | Invoice payments in the drawer tender breakdown | sonnet | S | T-71 | Y |
| T-74 | Reports and "today" by the store's time zone | sonnet | L | - | Y |
| T-75 | Dependency audit green | sonnet | S | - | Y |
| T-76 | Backend upgrades: ESLint 10 and multer 2 | sonnet | S | T-75 | Y |
| T-77 | Store-day leftovers: generated dates and file names | sonnet | S | T-74 | N |
| T-78 | Per-location days | sonnet | L | T-74 | Y |

## Multi-tenancy impact on v1.1

Full review, with file:line evidence for each finding: [V11-TENANCY.md](./V11-TENANCY.md) (2026-12-01, `main` at 12c3f7b; T-51 #153 and T-52 #154 still open).

- **OK (14):** every v1.1 table, job, SSE timer, webhook and email/SMS path carries the org. The catalogue test and the startup self-check enforce forced RLS on every table that has `org_id`. Invoice and PO numbers are per org. The remaining global uniques and the display hub keys are UUIDs. In T-52, READ_ONLY blocks writes in all four credential middlewares.
- **FIX:** display streams have no per-token cap (MEDIUM, T-53; T-52 already ends them on REVOKED). IP-keyed rate limits and the gift-card lockout are shared across tenants because hosted mode does not require `TRUST_PROXY` (MEDIUM, T-54). The default-org webhook path stays open when hosted (LOW, T-54).
- **RESPEC:** hosted tenant mail falls back to the platform's SMTP (T-55, owner decision). Admin bootstrap mails a plaintext password and depends on mail (T-56). Jobs ignore entitlements, which billing jobs must not (T-57). T-36 to T-42 each gain a "Tenancy" section: per-org jobs and timezones, `org_id` on new tables, per-org Stripe webhooks, an org-bound OAuth `state` for QuickBooks (HIGH), and offline queues keyed by org.

## Coverage

Rules 1-6: STANDARDS 4-17, T-01; cents everywhere: T-44 to T-46. Integration rules: T-09, T-02, T-33, T-40. Req 1: T-14, T-13. 2: T-10 to T-13. 3: T-39, T-40. 4: T-15 to T-18. 5: T-22 to T-25. 6: T-26, T-27. 7: T-19 to T-21 (`store_credits` kept separate, see T-19). 8: T-33, T-34, T-35. 9: T-32. 10: T-35. 11: T-28, T-29. 12: T-02 to T-04. 13: T-41 to T-43. 14: T-30, T-31. 15: T-36 to T-38. 16: T-05 to T-08.

## Later (Not now)

Tip pooling and payout; live Xero and QuickBooks Desktop sync (file imports are T-67), bill sync; combos, bundles, weight-priced items; public pay links; Square Loyalty adapter; storefronts; display ad playlists; kitchen screen.

## PROPOSED (no tasks, nothing started)

- One verified card path on real hardware.

## Corrections to Known repo facts

- `ReceiptDialog.tsx` is not test-only: `POS.tsx` opens it after every sale (T-08).
- The backend has no job runner; T-02 adds `services/jobs.ts` for T-23, T-26, T-36, T-40.

## Owner decisions (were open questions)

1. Money: convert all existing `DECIMAL` money columns to integer cents (T-44 to T-46). The API keeps dollars until a later change.
2. Open price: allowed only on registers an admin marks "Yard sale: allow manual prices", within product bounds, audited (T-17).
3. Display tips: the display may send a tip choice only when tips are on and it was paired as a touch screen (T-32).
4. Server PDFs: `pdfkit` is allowed in the backend (T-25, T-31).
5. RLS takes the next free migration number when it lands. The multi-tenancy plan (T-47 to T-52) is [RLS.md](./RLS.md); v1.1 paused after T-32 until T-50 merged. That happened, and T-33 to T-35 have landed since. Phases 11-13 start once the tenancy follow-ups their tasks list are in.
6. Hosted email (T-55): each shop picks the platform email add-on (monthly fee, billed by the console, flag on the entitlement) or its own provider (SMTP, SendGrid, Mailgun, Postmark). With neither, email is unavailable, never sent through the platform. Platform email has a daily cap per shop.
7. Hosted SMS (T-55): the same as email, a platform add-on or the shop's own Twilio account.
8. Console outage (T-58): access follows the last successful sync. A shop in good standing keeps working until the end of the period it has paid for, then a 14-day grace, then read-only until a sync succeeds. A successful sync always wins.
9. `order.created` keeps the customer's email, phone and card fields, hardened: card brand and last 4 only, a per-endpoint contact-data switch, https for contact data when hosted, signed with a timestamp, no payloads in logs (T-59).
10. Card payment at pickup is allowed (T-60).
11. Pickup cancel and refund is its own task (T-61).
12. One person may belong to several organizations (a volunteer who helps plant churches), switch between them, and see them together on a portfolio dashboard, then click in to manage each one (T-62, T-63). This lifts the T-56 "email is global" limit. Design, awaiting approval: [T-62-MULTI-ORG-DESIGN.md](./T-62-MULTI-ORG-DESIGN.md).
13. Memberships get a Stripe card form in the app (T-64).
14. The register gets a membership credit button (T-65).
15. Returns give back free-item usage and membership credit (T-66).
16. QuickBooks: each shop connects its own Intuit app tied to its own QuickBooks company. A guided screen takes the keys, shows the redirect URI, then tests, connects and pre-fills the mapping; a how-to guide covers the Intuit steps (T-40).
17. Accounting exports include files that import into QuickBooks Online, QuickBooks Desktop (IIF) and Xero, with import guides (T-67).

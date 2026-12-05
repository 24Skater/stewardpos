# T-71 One Zelle, and payment types everywhere money is taken

Tier: sonnet. Review: Y (tender, money, accounting). Branch: feat/T-71-tenders-follow-ups. Depends: T-68 (payment types), T-60 (pickup pay), T-23 (invoice payments), T-36/T-38 (membership payments). Source: owner decision 2026-12-04.

## A. One Zelle, not two
The register still has the old settings-driven Zelle button (method `zelle`, with a switch in Settings) next to the Zelle payment type T-68 seeded (custom, off).
- **Migration** (Postgres 077, SQLite 074): for every org whose old Zelle switch is on, enable that org's Zelle payment type, creating it if missing (reference optional, label "Confirmation #"). If the org mapped the legacy `zelle` tender source to an account, give the type's source (`custom:<id>`) the same account unless it already has one. The switch is then turned off in settings, so a second run changes nothing.
- **Remove** the old Zelle button from the register and the old switch from Settings. Zelle is managed only in the payment types screen. Every reader of the old switch (frontend and backend) is removed; the e2e specs and tests that used it are updated.
- **The server still accepts** method `zelle` (offline queues from older registers, API clients, history). Old payments are not rewritten. Reports, the drawer tender breakdown, the journal and receipts show legacy `zelle` payments as "Zelle"; where a breakdown lists tenders by name, legacy `zelle` and a custom type named Zelle are one "Zelle" line.
- Docs: payments guide; CHANGELOG.

## B. Payment types everywhere money is taken
Pickup pay, invoice payments and membership payments (a manual membership payment is an invoice payment on the renewal invoice; card-on-file renewals stay card).
- Accept `method: 'custom'` with `tenderTypeId` and an optional `reference` through `resolveCustomTenders` (unknown, other-org or disabled type is the same 400; reference rules per type). The type id and a name snapshot are stored. Invoice payments live in `invoice_payments`, which gets `tender_type_id` and `tender_name` (and `custom` in its method check) in the same migration.
- **Journal:** invoice payments use the same `custom:<typeId>` source as sales, so the mapping applies and exports (CSV, QBO, IIF, Xero) name the type.
- Receipts, invoice PDFs and payment history show the type name and reference.
- UI: enabled types as buttons with the reference box on the pickup pay screen, the invoice record-payment form and the membership payment form.
- Refunds: cancelling a paid pickup order records the refund against the same type (by its name). A type used by an invoice payment cannot be deleted either.

## C. Council follow-ups
- **Cashier note.** `tender_types.cashier_note` (optional text, at most 80 characters, trimmed, empty becomes null), edited on the payment types screen ("Note shown to the cashier") and shown in small muted text under the type's button at the register and on the pickup, invoice and membership screens; not on receipts. The migration copies the old Zelle destination (`settings.config.paymentMethods.zelle.destination`) into the Zelle type's note when the note is empty, whether the old switch was on or off, then removes it from settings.
- **One control.** The method select on the pickup, invoice and membership forms is replaced by one row of buttons: the built-in methods each form allows, then the enabled types, with the reference box for a type. One choice at a time: a built-in clears the type and reference; a type is method `custom` with its id.
- **Reports group by type.** `tender_types.legacy_method` (unique per org when set) is 'zelle' on the Zelle type. The payment mix and the drawer breakdown group custom payments by `tender_type_id` and fold legacy rows whose method equals a type's `legacy_method` into that type, labelled with the type's current name; legacy `zelle` with no such type stays a "Zelle" line. Saved name snapshots and the accounting sources do not change.

## Not now
Refunding invoice payments (none exist today); card-present processing for custom types; per-type fees.

## Tests
Migration (switch on enables the type and copies the mapping, switch off leaves it off, idempotent); legacy `zelle` accepted and labelled "Zelle"; register and settings show no old Zelle controls; custom type accepted on pickup pay, invoice payment and membership payment with reference rules and other-org refusal; journal ref for invoice payments; buttons on each screen; Postgres integration test of the migration data step and the invoice-payment journal ref.

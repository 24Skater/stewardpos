# T-73 Invoice payments in the drawer tender breakdown

Tier: sonnet. Review: Y (money). Branch: feat/T-73-drawer-invoice-payments. Depends: T-71. Source: owner decision 2026-12-04.

The drawer close lists takings by tender from `payments` only. Invoice payments and manual membership payments taken at a register are stored in `invoice_payments` with `drawer_session_id` and are missing from it.

## Build
- `getDrawerTenderTotals` (Postgres and SQLite) adds `invoice_payments` rows for the session in a UNION ALL branch aliased `p`, grouped with `TENDER_GROUP_SQL`; counts include them.
- A non-cash invoice payment at a register with an open drawer now carries the session too (before, only cash did); expected cash only reads cash rows, so it does not change.
- No shape change on the drawer routes or the frontend. Docs: `docs/guides/payments.md`; one CHANGELOG line. No migration.

## Not now
Backfilling `drawer_session_id` on older non-cash invoice payments.

## Tests
SQLite: sale plus cash invoice payment on one Cash line (count 2), custom type joins its line, other session or none excluded, expected cash unchanged. Postgres integration: the same.

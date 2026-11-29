# T-24 Finish the Quotes and Services screens as one flow

Tier: sonnet. Review: N. Branch: feat/T-24-quotes-flow. Depends: T-23.

## Pre-step
List what `AdminQuotes.tsx`, `AdminServices.tsx` and `ServicesPos.tsx` do today and what is stubbed; write it here before coding.

Findings (before coding):
- `AdminQuotes.tsx` (496 lines): lists quotes, status cards and filter, detail dialog (details, items, workflow), status changes through `PUT /status` (draft to sent is a plain flip, nothing is emailed), delete. Missing: send, PDF, accept with deposit, conversion to an order or an invoice, any link to invoices.
- `AdminServices.tsx` (339 lines): service catalog CRUD (name, category, price, unit type, active). Complete for its purpose; unchanged.
- `ServicesPos.tsx` (483 lines): picks a customer and services, collects booking details, previews a total client-side and creates a draft quote (server prices it). Missing: any payment, invoice lookup, anything after the quote exists.
- Invoices (T-23): API only; no client module, hooks, route or nav entry.
- Gap: `GET /api/invoices` could not find an invoice by number, so the register could not look up INV-000123 without paging. Added a `number` filter (small backend glue, no migration).

## Goal
Quote -> accepted -> order (pay now at the register) or invoice (pay later) -> payments -> receipt, all visible on one document page.

## Files
- `AdminQuotes.tsx`: send, accept (with optional deposit), convert to order or invoice.
- New `src/pages/admin/AdminInvoices.tsx`: list by status, detail with payments, record payment, void.
- `ServicesPos.tsx`: take an invoice payment at the register (looks up by number).
- `src/lib/api/invoices.ts`.

## Tests
Convert quote to invoice; record payment updates status; register pays an invoice.

## Docs
`docs/guides/quotes-invoices.md`.

# T-22 One line-item pricing path for quotes, invoices and orders

Tier: sonnet. Review: Y (money). Branch: feat/T-22-document-pricing. Depends: T-11, T-46.

## Goal
Quotes and invoices price lines with the same code as the register.

## Pre-step
Read `backend/src/api/routes/quotes.ts` (226 lines) and `services.ts` (169): note where quote totals are computed today and whether they trust client prices. Write it here.

### Findings (before the change)
- Quote totals were never computed on the server. `quotes.ts` validated `items[].unitPrice`, `items[].lineTotal`, `subtotal`, `taxTotal` and `total` from the body and the adapters stored them as sent (converted to cents). A client could store any quote total. There was no quote-to-order conversion anywhere, so nothing reprices a quote today.
- Quote lines were service-or-free-text only (`quote_items` had `service_id`, `description`, no product columns). There were no discounts on quotes. `services` has `base_price_cents`, `unit_type` (flat/hourly/daily/per_item), `is_active`, and no tax class, so services take the default tax class.
- `quotes`/`quote_items` money is already integer cents (T-46); the adapters take and return dollars.
- The only caller of `quotesApi.create` is `ServicesPos.tsx`, which computed totals in the browser.
- Design question: the register's tax runs inside `repriceOrder`, which only knew catalog products and gift cards. Services could not go through it without a second tax pass, so `repriceOrder` and `priceCart` take a `serviceLines` option (same pass, taxable, discountable) and `priceDocument` calls `priceCart` with it.

## Files
- New `backend/src/services/documentPricing.ts`: `priceDocument(lines)` where a line is `{ productId, variantId?, modifierOptionIds?, quantity } | { serviceId, quantity, hours? }`; services priced from `services` rows; delegates products to `priceCart`; tax via `computeTax`. Returns cents.
- `quotes.ts` create/update: replace any client totals with `priceDocument`.

## Tests
Quote with a product and a service equals the same cart priced at the register; client-sent totals ignored.

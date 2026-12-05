# T-69 Donation line at checkout

Tier: sonnet. Review: Y (money, tax). Branch: feat/T-69-donation-line. Depends: T-11 (tax engine reserves `nonTaxable` for donations), T-39 (journal). Source: owner choice 2026-12-04, PROPOSED "Untaxed donation line at checkout".

A customer often adds a gift on top of a purchase ("round up", "add $5 for the mission trip"). Today the cashier has to ring it as a product, which taxes it unless someone set up a special product, puts it in sales revenue and counts it as an item sold.

## Build
- **Register:** an "Add donation" action on the cart: preset amounts the admin sets (default $1, $5, $10), a custom amount, and "Round up to the next dollar" when the total is not whole. One donation line per sale; adding again replaces it. It can be removed before payment.
- **Order line:** a donation is an order line with `kind = 'donation'`, no product, no inventory, no modifiers, no discounts, no loyalty points, and the tax engine's `nonTaxable` path (tax 0). Amount in integer cents, at least 1 cent and at most a cap the admin sets (default $1,000), validated on the server; the client total is never trusted. Stored like other lines so existing order reads keep working; check every place that assumes a line has a product.
- **Settings:** on or off (off by default), the preset amounts, the cap, and the receipt label (default "Donation"). Permission: the one that guards checkout settings today.
- **Receipt:** the donation shows on its own line below the items and above tax. Optional receipt note set by the admin (for example "No goods or services were provided in exchange for this donation"); the app gives no tax advice and adds no wording of its own.
- **Refunds:** a donation line can be refunded in full on its own or with the sale. Partial refunds of a donation line are not offered.
- **Reports:** donations are excluded from item sales, product counts and the margin report, and shown as their own total in the sales summary, drawer close and Z report.
- **Journal:** a new mappable source `donation` (T-39 mapping screen, exports from T-67), credit side, defaulting to unmapped with a warning like other new sources.
- **Webhook:** `order.created` includes the donation line with `kind: 'donation'` so Table can ignore or route it. No new customer data.
- **Offline (T-42):** a queued sale may carry a donation line; re-pricing on sync treats it as above.
- **Inbound orders (T-33):** a donation line on an inbound order is accepted with the same rules.
- Docs: the checkout guide, the accounting guide; one CHANGELOG line.

## Not now
Donor receipts or year-end statements, recurring donations, designating a donation to a fund (fundraiser tagging, T-70, covers attribution).

## Tests
Donation adds no tax; cap and minimum enforced on the server; one donation per sale; round-up amount; excluded from item and margin reports; own total in summary and drawer close; refund in full; journal source and unmapped warning; webhook kind; offline sale with a donation; inbound order with a donation; feature off hides the action and refuses the line.

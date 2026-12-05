# Tax setup

Tax law varies by place and changes over time. This guide describes how StewardPOS stores tax settings; it is not tax advice. Check your local rules, or ask your accountant, before you rely on any rate.

## What exists

| Thing | Meaning |
|-------|---------|
| Jurisdiction | A taxing authority, such as a state or a city. A name only. |
| Rate | A percentage that belongs to one jurisdiction. Stored in basis points: 8.25% is 825. |
| Class | A named bundle a product can point at. Kind is `taxable` (uses the store default), `exempt`, or `rates` (uses the rates linked to it). |

Three store settings sit alongside them, all defaulting to today's behavior:

- `tax_mode`: `exclusive` (tax is added on top of the price) or `inclusive`. Default `exclusive`.
- `tax_rounding`: `order` rounds the tax once on the whole order, `line` rounds each line. Default `order`, which is what the till does today.
- `tax_default_taxable`: whether a product with no class is taxed. Default on.

## Upgrading from a single rate

On upgrade, if your store had a default tax rate above zero, it becomes a jurisdiction named "Default", one rate with the same percentage, and a class named "Standard" linked to that rate. The old default-rate setting is left in place. Totals do not change: this release only stores the data, and the till keeps using the old setting until the pricing change that reads these tables ships.

## Managing it

Needs the Settings permission (read to view, write to change). Every change is recorded in the audit log.

| Action | Endpoint |
|--------|----------|
| Jurisdictions | `GET/POST /api/admin/tax/jurisdictions`, `PUT/DELETE /api/admin/tax/jurisdictions/:id` |
| Rates | `GET/POST /api/admin/tax/rates`, `PUT/DELETE /api/admin/tax/rates/:id` |
| Classes | `GET/POST /api/admin/tax/classes`, `PUT/DELETE /api/admin/tax/classes/:id` |

Rates are whole basis points between 0 and 10000. A class takes `rateIds`, the rates it applies. Deleting a jurisdiction deletes its rates, and deleting a rate removes it from every class.

## The Tax screen

Admin > Tax (Settings permission) manages jurisdictions, rates and classes. Rates are typed as percentages (6.25 becomes 625 basis points). Assign a class to a product in Inventory with the Tax class picker; products with none use the Standard class. The single "Default Tax Rate" field in Settings is gone: edit the rate on the Tax screen instead. Stores that never configured a Standard class keep pricing with the old default rate.

## What the register shows

The register asks the server to price the cart (`POST /api/orders/quote`) and shows that tax and total, so the figure on screen is the figure charged, including tax classes, several rates and exemptions. If the quote cannot be fetched, the register shows a local estimate from the old default rate until it can.

## Tax-exempt sales

Turn on the "Tax exemption at sale" feature switch (Settings > Features). The register then shows a **Tax exempt** action in checkout that asks for the customer's certificate number and an optional reason. The server prices the sale with no tax, stores the certificate and reason on the order, and the audit log records the order with them. A customer record can carry a default certificate that pre-fills the field. With the switch off, a sale carrying an exemption is refused. Card payments send the same exemption so the amount charged matches the order. Check your local rules for what certificates you must keep.

## Receipts

A receipt prints one tax line per rate charged (for example "State (6.00%)" and "City (2.50%)"), as the rates were when the sale was made, so editing a rate later never changes an old receipt. An exempt sale prints its certificate number.

## Report: tax by rate

Admin > Reports > Tax shows, for the chosen period and register or location filter, the orders, taxable sales and tax collected for each rate (`GET /api/reports/tax-by-rate`, Reports permission). Rows are grouped by the rate name and percentage as sold, so a rate changed mid-period appears as two rows.

## Refunds

A sale stores each line's tax (per rate, in cents). A return refunds the returned units' share of that stored tax, never today's rates, so a rate changed after the sale does not change a refund. Shares are cumulative per line: each return refunds `round(tax x units returned so far / units sold)` minus what earlier returns already took, so any number of partial returns adds up to exactly the tax charged and the last unit takes the rounding remainder. Each return writes negative `order_tax_lines` rows (linked by `return_id`), so the tax-by-rate report shows tax net of refunds, dated by the original sale. With inclusive pricing the tax is reported but not added on top of the refund. Orders sold before this version have no stored line tax and keep the earlier behaviour, an even share of the order's tax by subtotal, with no negative rows.

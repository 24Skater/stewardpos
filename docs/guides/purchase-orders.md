# Vendors and purchase orders

Screens: Purchase Orders and Vendors in the admin menu. API: `inventory` permission, read to look, write to change. Requests carry cents, responses show dollars.

## Vendors

`GET/POST /api/vendors`, `PATCH /api/vendors/:id`: name, email, phone and optional `externalSource` / `externalId` (unique together) for sync.

## Purchase order status

```
draft --send--> sent --receive--> partly_received --receive--> received
  |               |                    |                           |
  +--cancel-------+                    +----------close-----------+--> closed
```

- `POST /api/purchase-orders` creates a draft with a gap-free `PO-000123` number. Each line is a product (and variant, optional only when the product has one variant), a whole quantity and a unit cost in cents.
- `PATCH /:id` edits a draft only; sending `lines` replaces all of them.
- `POST /:id/send` emits `purchase_order.sent`. `POST /:id/cancel` works on a draft or sent order that has received nothing. `POST /:id/close` ends a sent, partly received or received order (use it to give up on the rest of a short delivery).
- `POST /:id/receive` with `{ lines: [{ lineId, qty, unitCostCents? }] }` works on sent and partly received orders only. A line cannot go past its ordered quantity, even across several receives; a refused receive changes nothing. When every line is complete the order becomes `received` and `purchase_order.received` is emitted.

## What receiving changes

For each received line, in one transaction: the variant's `stock` goes up by the quantity, and the variant's `unit_cost_cents` is set to the received cost (the request's `unitCostCents`, else the line's cost). Cost is the last received cost, not an average. Two receives at once on the same order queue on a row lock, so the totals always add up.

Check your local rules for how purchase costs affect inventory valuation and tax.

## Screens

- **Vendors**: add and edit suppliers. A vendor needs an email before a purchase order can be emailed.
- **Purchase orders**: list by status; open an order to mark it sent, cancel or close it, receive stock (enter a quantity per line), download the PDF or email it to the vendor. Emailing does not change the status; use "Mark as sent" for that.

## Suggested purchase orders

`GET /api/purchase-orders/suggested` lists every enabled variant at or below its low-stock threshold (the per-variant value, else `config.lowStockThreshold`, else 10). Each is suggested at `2 x threshold - stock` units (at least 1), so the order brings it back to twice its threshold. Products have no preferred-vendor field, so a variant's vendor is the one on its most recent purchase order that was not cancelled, at that line's cost. Variants never ordered before are grouped under "No vendor yet" with no cost; pick a vendor when creating the draft (their cost starts at $0.00 until you correct it).

## PDF and email

`GET /api/purchase-orders/:id/pdf` returns the order as a PDF named for its number (for example `PO-000007.pdf`): store header and logo, the number, ordered and expected dates, the vendor as "Supplier" with email and phone, one row per line (product name and SKU, quantity, unit cost, amount), the total and any notes. There is no tax. `POST /api/purchase-orders/:id/email` sends it to the vendor through the `purchase_order` message template; a cancelled order or a vendor without an email is refused.

## Margin report

`GET /api/reports/margin-by-product` (`reports` read, same `from` and `to` as the other reports; the Reports screen has a Margin tab). For each product, margin is revenue less cost, where cost is units sold times the variant's last received cost (`unit_cost_cents`), and margin percent is margin over that revenue. A unit whose variant has no recorded cost is unknown, not free: it is left out of cost, margin and the totals, and a product with no costed unit shows "no cost". A cost of zero is a real cost. Refunds are not netted out of the figures.

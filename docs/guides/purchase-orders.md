# Vendors and purchase orders

API only for now (`inventory` permission: read to look, write to change). Requests carry cents, responses show dollars.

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

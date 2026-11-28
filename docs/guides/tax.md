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

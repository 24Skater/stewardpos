# Tips

Optional tip step at checkout. Off by default.

## Turn it on

1. Settings, Features: switch on `tips` (stored as `settings.features.tips`).
2. Optional, in `settings.config` (validated on save):
   - `tipPresetsBps`: up to 6 whole numbers from 0 to 10000 in basis points, for example `[1500, 1800, 2000]` for 15%, 18%, 20%. Default `[1500, 1800, 2000]`.
   - `tipAllowCustom`: `false` hides the custom amount field and makes the server refuse custom amounts. Default `true`.

## How it is calculated

- A preset is a percentage of the pre-tax amount after discounts (the order total less tax, which is also correct when prices include tax). Rounding is half-up in whole cents.
- A custom amount is whole cents, 0 to 1,000,000 ($10,000).
- The tip is added after tax is computed, so it is never taxed.
- The order `total` includes the tip, so tender validation, change and the card charge all use the total with tip. `orders.tip_cents` holds the tip on its own.
- The register sends only `tip: { presetBps }` or `tip: { amountCents }`. The server computes the cents and refuses a tip while the feature is off, a preset that is not in the configured list, or a custom amount when custom tips are disabled.

## Where it shows up

- Receipts print a separate Tip line.
- Cash drawer expected cash includes the tip on a cash sale, because the cash taken is the total with tip.
- Sales reports keep tips out of `net` (and gross and tax). `GET /api/reports/sales-summary` returns tips as a separate `tips` field.
- The `order.created` webhook event data includes `tip` (dollars) and `tipCents`.

## Not included

Tip pooling and payout are out of scope. Check your local rules on how tips must be recorded and paid out.

## Refunds

A return refunds the tip in proportion to the value returned (`tip x returned value / order value`, cumulative across returns). The last return takes the rounding remainder, so all refunds together never exceed the tip taken. The tip refund is part of the return's total and is stored on the return as `tip_cents`.

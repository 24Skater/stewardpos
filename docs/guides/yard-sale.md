# Yard sale: open-price items and quick keys

Sell items at a price the cashier keys in, on the registers you choose, plus a favorites grid for fast ringing. Off by default.

## Set it up

1. Settings, Features: switch on `openPrice` (stored as `settings.features.openPrice`).
2. Admin > Registers, edit the register: switch on "Yard sale: allow manual prices". Only registers with this switch can ring an open price. Changing it needs the `registers` write permission and is recorded in the audit log.
3. Admin > Inventory: add a product (for example one called `Item`) and switch on "Open price". Give it one variant with plenty of stock, because every sale still takes a unit from a variant. Base price is ignored for an open-price product.
4. Optional bounds, in cents:
   - Per product: the Lowest price and Highest price fields (blank means the store default).
   - Store-wide, in `settings.config` (validated on save): `openPriceMinCents` (default 1) and `openPriceMaxCents` (default 100000, which is $1,000). The minimum cannot exceed the maximum.

## At the register

- Tapping an open-price item opens an amount pad. Digits shift in from the right, so 2, 5, 0 reads $2.50. The Add button stays off until the amount is inside the bounds.
- A "+ Item" key rings the product named `Item` (or the first open-price product) without searching for it.
- Two prices of the same item sit on separate lines; the same price on the same item merges into a quantity.
- On a register without the switch, or with the feature off, open-price items are hidden from the catalog, the Item key and the quick keys.

## What the server accepts

The register never sends a price except `openPriceCents` on a cart line, and the server honors it only when all of these hold:

- the `openPrice` feature is on;
- the register making the request has "allow manual prices" on;
- the product is marked open price;
- the amount is a whole number of cents inside the product's bounds (or the store bounds when the product has none).

Anything else is a 400, including:

- `openPriceCents` on a product that is not open price;
- an open-price product sent without `openPriceCents` (there is no catalog price to fall back to).

This applies the same way to quotes, checkout, and the card terminal charge. The keyed price then goes through discounts and the tax engine exactly like a catalog price.

Every sale that includes an open price writes an `open_price_sale` audit entry holding the register and each line's product, quantity and unit price in cents.

## Quick keys

A favorites grid shown from the "Quick keys" chip on the register.

- Admin > Quick Keys edits the order, either store-wide or for one register. A register with keys of its own uses those and ignores the store-wide grid.
- Up to 60 keys, each product once. Saving replaces the whole grid and is audited.
- A key whose product was deleted disappears; open-price keys are hidden on registers that may not ring them.

Check your local rules on how cash sales without a catalog price must be recorded.

# Modifiers

Option groups on a product, such as milk or size, with a price change per option and a note per cart line.

## Set up

1. Admin, Modifiers: add a group. Set the minimum and maximum number of choices (leave the maximum blank for no limit) and whether it is required. A required group needs at least one choice even when its minimum is 0.
2. Add options to the group. The price change is in dollars and may be negative. Mark an option Default to have it pre-selected, or Sold out to stop it being sold.
3. Admin, Inventory, edit a product: tick the groups it sells. Each change saves at once. The same panel has a product-level Sold out switch.

Per-product minimum, maximum and required overrides exist in the API (`PUT /api/admin/modifiers/products/:id/groups`) and are kept when you tick groups on the product form, but they are only editable through the API.

## At the register

- A product with groups opens the option picker when it is tapped or scanned. Required groups are marked, and Add stays disabled until every group has enough choices. Options past a group's maximum are disabled, and sold-out options are disabled.
- A one-choice group swaps the selection when another option is tapped.
- The note is limited to 200 characters.
- The cart shows the chosen options and the note under the item. The same product with different options or a different note is a separate line; identical lines merge.
- A sold-out product cannot be added.
- The receipt prints each option and the note under the item.

## Pricing

The register only sends option ids and the note. The server reads each option's name and price, checks the group rules and sold-out state, adds the price changes to the unit price before discounts and tax, and returns the totals. The cart price shown before the quote arrives is a display estimate. The same ids are sent to the quote, the sale and the card terminal charge.

## How the register knows a product has groups

`GET /api/products` returns `hasModifiers` on each product (and `soldOut`). The register fetches `GET /api/products/:id`, which includes `modifierGroups` with live options, only when `hasModifiers` is true.

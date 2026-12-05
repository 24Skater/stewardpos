# T-72 Donation-only sales

Tier: sonnet. Review: Y (money, order validation). Branch: feat/T-72-donation-only-sales. Depends: T-69 (donation line), T-70 (campaign tagging). Source: owner decision 2026-12-04.

T-69 refuses a sale that has only a donation: the quote and order schemas need an item or gift card, and `repriceOrder` throws without items. Someone who walks up only to give must be rung up as a donation-only sale.

## Build
- **Validation:** a sale with a donation and no items or gift cards is valid on `POST /orders`, `/orders/quote`, `/terminal/charge`, the customer display cart, the offline queue and sync, and inbound orders (`lines` may be empty when `donation` is present). Neither items, gift cards nor a donation is refused with the existing error. The feature switch and the cap still apply.
- **Totals:** subtotal is the donation, tax 0. A discount has nothing to apply to and is ignored (the existing clamp to the discountable amount), not an error. A tip follows the existing rules on a tip base that excludes the donation, so the base is 0.
- **Register:** "Add donation" works on an empty cart; the cart shows only the donation; Checkout is enabled; the receipt prints the donation and the admin's note. Every empty-cart guard in the register, the quote effect and the display feed is checked.
- **Reports:** adds nothing to gross or net sales, item sales or margin; shows in donations and the drawer close; counts in `orderCount` (it is a transaction). Campaign tagging applies as for any sale.
- **Refund:** the donation line refunds in full. **Journal:** tender debit and donation credit only. **Webhook:** `order.created` with a single `kind: 'donation'` line.
- Docs: `docs/guides/donations.md`; one CHANGELOG line. No migration.

## Not now
Donor receipts, recurring donations, fund designation.

## Tests
Donation-only quote, order (cash) and card charge; refused with the feature off, over the cap, and with nothing to sell; tax 0 and totals; discount ignored; tip 0; report figures and orderCount; drawer donations; journal balance; refund; offline sync; inbound; customer display; webhook; register pays an empty cart plus donation; receipt.

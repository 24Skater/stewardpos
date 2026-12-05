# Donations at checkout

A customer can add a gift on top of a purchase ("round up", "add $5 for the mission trip"). It is rung as a donation line, not as a product: it is not taxed, not discounted, not counted as an item sold, and not part of sales revenue. This app gives no tax advice and adds no receipt wording of its own; check your local rules.

## Set up

1. Settings, Features: switch on **Donations at checkout** (`settings.features.donations`). It is off by default. With it off, the register hides the action and the server refuses a donation line.
2. Settings, Features, Donations (saved in `settings.config`, validated on save):
   - `donationPresetsCents`: up to 8 one-tap amounts, in cents. Default 100, 500, 1000 ($1, $5, $10).
   - `donationMaxCents`: the most one donation may be, in cents. Default 100000 ($1,000).
   - `donationLabel`: the line's name on the receipt, 1 to 40 characters. Default "Donation".
   - `donationReceiptNote`: optional text printed under the totals on a sale that has a donation, exactly as you write it (for example "No goods or services were provided in exchange for this donation"). Up to 300 characters.

Changing settings needs the same permission as the other checkout settings.

## At the register

With a sale in the cart, **Add donation** offers the preset amounts, **Round up** (the amount that brings the total to the next whole dollar, shown only when the total is not whole) and a custom amount. There is one donation per sale: choosing again replaces it, and **Remove** (or the trash icon on its cart line) takes it off before payment.
The amount is a whole number of cents, at least 1 and at most `donationMaxCents`. The register sends only the amount; the server checks it and prices the line, and never uses a total from the client (`donation: { amountCents }` on `POST /api/orders`, `/api/orders/quote`, `/api/terminal/charge` and the customer display cart). A tip is worked out on the sale without the donation.

## A donation on its own

Someone who only wants to give is rung up as a donation-only sale: **Add donation** works on an empty cart, the cart shows just the donation line and Checkout is on. A sale with neither an item, a gift card nor a donation is still refused ("A sale needs at least one item"). The same holds on `POST /api/orders`, `/api/orders/quote`, `/api/terminal/charge`, the customer display cart, queued offline sales and inbound orders (`lines` may be empty when `donation` is present).

- Subtotal and total are the donation; tax is 0.
- A discount has nothing to apply to (donations are never discounted), so it is ignored, as on any sale where it exceeds the discountable amount; it is not an error.
- A tip is worked out on the sale without the donation, so a donation-only sale has a tip base of 0 and a percentage tip is 0.
- Sales summary: the sale adds nothing to gross or net sales, item sales or margin, shows in **Donations** and in the drawer's **Donations taken**, and does count in the order count (it is a transaction).
- Journal: tender debit and donation credit only. Refund: the donation line refunds in full. Webhook: `order.created` with a single line of `kind: "donation"`. Campaign tagging works as for any sale.

## Receipt, refunds and reports

- The receipt shows the donation on its own line below the items and above tax; the subtotal is the items only. This is the same on the printed receipt and the emailed one.
- A donation line can be refunded in full on its own or with the sale. There is no partial refund of a donation; refunding it puts no stock back and takes no tip share.
- Sales summary, sales by day, by cashier, register and location, item sales, product counts and the margin report leave donations out. The sales summary shows **Donations** as its own figure (donations taken less donations refunded), and the drawer screen shows **Donations taken** for the session. Donation money is part of the cash and card the till took, so expected cash is unchanged.

## Accounting

Donations are the mappable source `donation` (credit) on Admin, Accounting; a refunded donation reverses it. It starts unmapped and appears with the other unmapped warnings until you give it an account ([accounting.md](./accounting.md)).

## Webhooks, offline and inbound orders

- `order.created` carries the donation in `lines` and in `items` with `kind: "donation"` (other lines are `"item"`), plus `donationCents` on the order, so a kitchen or online store can ignore or route it. No customer data is added.
- A sale queued offline may carry a donation. It is priced again on sync under the settings then in force, so a donation over the cap at that time is refused like any other bad line ([offline.md](./offline.md)).
- An inbound order ([inbound-orders.md](./inbound-orders.md)) may include `"donation": { "amountCents": 500 }` beside `lines`, with the same rules.

## Not included

Donor receipts or year-end statements, recurring donations, and designating a donation to a fund.

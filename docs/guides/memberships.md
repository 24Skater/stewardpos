# Memberships

Plans, members and renewal invoices. Members pay by hand: each period the server raises an invoice and you record the payment. A member can instead keep a card on file and be charged automatically (see Card renewals).

Admin screen: **Memberships** (`/admin/memberships`, `services` permission). API: `/api/admin/memberships`.

## Plans

A plan has a name, a price, a billing interval (`month`, `quarter`, `year`), optional `benefits` and an open or closed flag. A closed plan keeps its members but takes no new ones. A price change applies from each member's next renewal; invoices already raised do not change.

## Benefits at the register

A plan can carry benefits, edited in the plan dialog (**Member benefits**): a member discount in percent, free items (a product and how many per period) and prepaid credit per period. They apply to a customer with an `active` subscription only; a paused, cancelled or past-due member gets nothing. The register sends the picked customer and the server prices everything, so a quote, a card charge and the sale agree. The picked customer shows a badge with the plan name and any credit left.

- **Discount.** Taken off before tax, as a discount with source `membership`, after any other discount on the sale.
- **Free items.** Up to `perPeriod` units of each product per subscription period are free (their price is a discount, so tax is computed on what remains). Use is recorded in `membership_benefit_usage` inside the order transaction, under a row lock, so two registers selling the last free item cannot both get it: the loser is refused and prices the cart again. A new period starts from zero.
- **Prepaid credit.** Granted once per renewed period, in the same transaction as the renewal (a period is never granted twice). It is a ledger (`membership_credit_ledger`): the balance is the sum of grants and spends. A sale spends it with the `membership_credit` payment method; the server binds the payment to the customer's active subscription and refuses more than the balance. Unused credit carries over. At the register, the payment screen shows **Membership credit** when the picked customer has credit left; **Use credit** applies the lower of the balance and the amount due (after any store credit or gift card), the rest goes to the chosen method, and the badge balance refreshes after the sale.
- **Returns.** Processing a return's refund (`POST /api/returns/:id/process-refund`) gives benefits back inside one transaction, once per return (a repeat is a no-op). Free items: the sale remembers which units were free (`orders.membership_use`); a return restores up to that many units of the returned product, over all its returns, by lowering the usage row (never below zero), but only while the sale's period is still the subscription's current period. An ended period is not reopened. Credit: when the refund method is `original_payment` and the sale was paid with `membership_credit`, the credit share of the refund goes back as a positive `refund` ledger row linked to the return (`return_id`, one per return). The share is the credit paid times the refund over the sale total, rounded down, never more than the credit still unrefunded; the rest of the refund goes to the card as before (a sale paid wholly with credit needs no card). Other refund methods restore free items only.
- **Not yet.** The register offers the credit tender for cash, your own payment types and other methods but not for card (the card reader charge is priced without it).

`benefits` is stored with the plan as `discountBps`, `freeItems: [{ productId, perPeriod }]` and `prepaidCreditCents`.

## How a period is billed

- Enrolling a customer starts their first period today (or on a later `startDate`) and, when it starts today, invoices it at once.
- An hourly job (one pass per organization) raises one invoice for every active subscription whose renewal date has arrived, then moves the subscription to the next period. The invoice is sent, has no tax, and is due seven days after the period starts.
- A period is billed once. The renewal row is unique per subscription and period, and it is written in the same transaction as the invoice, so running the job twice, or two servers at once, never double-bills.
- Pausing stops billing; resuming continues, and a renewal date that passed while paused restarts today (the paused weeks are not back-billed). Cancelling is final and stops everything.

All dates are the store's calendar days (`settings.timezone`), so a renewal falls on the day the customer expects wherever the server runs. Month-end dates clamp (31 January renews on 28 February) and then keep stepping from there.

## Reminders and past due

The `membership_reminder` template (Admin > Templates) is sent by email, or by text when the member has no email, a phone and texting is on. Each message is sent once:

| When | What |
|------|------|
| 3 days before renewal | Reminder (only for a member with nothing owing) |
| Renewal day | Invoice raised, reminder |
| 3 days after | Reminder if the invoice is unpaid |
| 7 days after | Last reminder; the subscription becomes `past_due` |

A past-due member is not billed again while the invoice is open. When the renewal invoice is paid in full, the next pass (or the payment itself, from the Memberships screen) returns them to `active`.

## Taking payment

**Record payment** on the Memberships screen pays the open renewal invoice in full through the normal invoice payment path (`POST /api/admin/memberships/subscriptions/:id/payments`), so it is audited and counted like any invoice payment. The payment can be cash, card, other or one of your payment types (see [payments.md](./payments.md)); a type can ask for a reference. Paying the invoice from the Invoices screen works too.

## Card renewals

A subscription has a `paymentMode`: `manual` or `card`. Card mode needs the org's Stripe secret key in Settings > Payments; without it nothing is charged.

Only Stripe references are stored (customer `cus_...`, payment method `pm_...`); the card itself goes from the member's browser to Stripe and never reaches this server. To switch a member to card (all `services` write, under `/api/admin/memberships/subscriptions/:id`):

1. `POST /card/setup` creates the Stripe customer (once) and a SetupIntent, and returns its `clientSecret`.
2. The browser confirms it with Stripe.js and the card details.
3. `POST /card` with `{ "setupToken": "<confirmed SetupIntent id>" }` keeps the references and sets `paymentMode` to `card`. `DELETE /card` returns to manual.

In Admin > Memberships this is the **Add card** button on a member's row. It needs the org's Stripe **publishable key** (`pk_...`) in Settings > Payments (Stripe fields, stored as `config.stripePublishableKey`; it is public, unlike the secret key, and a value not starting with `pk_` is refused). Without it the button is not shown. The button opens a dialog that starts the setup, shows Stripe's Payment Element and confirms the SetupIntent in the browser (`redirect: 'if_required'`), then posts the `seti_...` id; Stripe errors show inside the dialog. A member with a card shows a **Card on file** badge and a **Remove card** button (with a confirmation) that returns them to manual payment. Stripe.js is loaded only when the dialog opens. The Content-Security-Policy in `nginx-security-headers.conf` allows `https://js.stripe.com` (script and frame), `https://hooks.stripe.com` (frame, for 3-D Secure) and `https://api.stripe.com` (connect).

Each period, right after the renewal invoice is raised, the job charges its balance off session. The charge uses the idempotency key `renewal:<subscriptionId>:<periodStart>` and runs outside the database transaction, so the hourly retry of an unpaid invoice reuses the same key and Stripe never charges twice. A success is recorded through the normal invoice payment (method card, reference the PaymentIntent id). A decline, a card needing authentication or a Stripe outage leaves the invoice unpaid and the usual reminders and the move to `past_due` apply. Retries run while the subscription is active; Stripe replays a recorded decline for 24 hours rather than charging again.

Stripe tells the server about payments that settle later at the org's own URL, shown in Admin > Webhooks: `/api/webhooks/<orgId>/stripe`. Add the endpoint in the Stripe dashboard with these events (besides the card-reader ones already in use):

- `payment_intent.succeeded`: a renewal payment the job did not record (it crashed, or the payment was still processing) is recorded once.
- `invoice.payment_failed`: logged only; dunning follows our own invoices.

Each event is claimed once per org on `webhook_events`, so a redelivery does nothing.

## Events

`subscription.renewed`, `subscription.past_due` and `subscription.cancelled` are available to webhooks. See [webhooks.md](webhooks.md).

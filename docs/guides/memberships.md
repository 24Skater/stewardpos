# Memberships

Plans, members and renewal invoices. Members pay by hand: each period the server raises an invoice and you record the payment. Card collection is not built; a subscription stores `paymentMode` (`manual` today) and an unused card reference for later.

Admin screen: **Memberships** (`/admin/memberships`, `services` permission). API: `/api/admin/memberships`.

## Plans

A plan has a name, a price, a billing interval (`month`, `quarter`, `year`), optional `benefits` and an open or closed flag. A closed plan keeps its members but takes no new ones. A price change applies from each member's next renewal; invoices already raised do not change.

## Benefits at the register

A plan can carry benefits, edited in the plan dialog (**Member benefits**): a member discount in percent, free items (a product and how many per period) and prepaid credit per period. They apply to a customer with an `active` subscription only; a paused, cancelled or past-due member gets nothing. The register sends the picked customer and the server prices everything, so a quote, a card charge and the sale agree. The picked customer shows a badge with the plan name and any credit left.

- **Discount.** Taken off before tax, as a discount with source `membership`, after any other discount on the sale.
- **Free items.** Up to `perPeriod` units of each product per subscription period are free (their price is a discount, so tax is computed on what remains). Use is recorded in `membership_benefit_usage` inside the order transaction, under a row lock, so two registers selling the last free item cannot both get it: the loser is refused and prices the cart again. A new period starts from zero.
- **Prepaid credit.** Granted once per renewed period, in the same transaction as the renewal (a period is never granted twice). It is a ledger (`membership_credit_ledger`): the balance is the sum of grants and spends. A sale spends it with the `membership_credit` payment method; the server binds the payment to the customer's active subscription and refuses more than the balance. Unused credit carries over.
- **Not yet.** Refunding a sale does not give back free item use or membership credit, and the register has no button for the credit tender yet (it is accepted by `POST /api/orders` with `customerId` and a `membership_credit` payment).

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

**Record payment** on the Memberships screen pays the open renewal invoice in full through the normal invoice payment path (`POST /api/admin/memberships/subscriptions/:id/payments`), so it is audited and counted like any invoice payment. Paying the invoice from the Invoices screen works too.

## Events

`subscription.renewed`, `subscription.past_due` and `subscription.cancelled` are available to webhooks. See [webhooks.md](webhooks.md).

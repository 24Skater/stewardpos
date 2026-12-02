# Memberships

Plans, members and renewal invoices. Members pay by hand: each period the server raises an invoice and you record the payment. Card collection is not built; a subscription stores `paymentMode` (`manual` today) and an unused card reference for later.

Admin screen: **Memberships** (`/admin/memberships`, `services` permission). API: `/api/admin/memberships`.

## Plans

A plan has a name, a price, a billing interval (`month`, `quarter`, `year`), optional `benefits` and an open or closed flag. A closed plan keeps its members but takes no new ones. A price change applies from each member's next renewal; invoices already raised do not change.

`benefits` is stored with the plan (`discountBps`, `freeItems: [{ productId, perPeriod }]`, `prepaidCreditCents`). Billing does not apply them: nothing at checkout reads them yet.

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

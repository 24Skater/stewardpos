# Quotes and invoices

Quotes are server-priced (see `documentPricing`): a line names a product or service and a quantity, and the server computes every price, tax and total. An invoice is the billable record that follows. This page covers the invoice API; the screens, PDF, email and aging report are later tasks.

Tax, payment terms and invoice rules differ by place: check your local rules before relying on the defaults here.

## Money

Everything is stored as integer cents (`*_cents` columns). Responses use dollars, like quotes (`total`, `paid`, `balanceDue`, `unitPrice`). Requests that move money carry cents (`amountCents`, `depositCents`), so a payment is never a floating point number.

## Numbers

Each invoice gets the next integer for its organization, shown as `INV-000123` (`displayNumber`; the integer is `number`). The counter is bumped in the same transaction as the insert, under a row lock, so numbers are sequential and gap-free: an invoice that fails to be created gives its number back. A voided invoice keeps its number.

## Statuses

`draft`, `sent`, `partly_paid`, `paid`, `overdue`, `void`. An invoice is created as `draft` (default) or `sent`. Payments move it to `partly_paid`, then `paid`. A daily job flips `sent` and `partly_paid` invoices whose due date has passed and which still have a balance to `overdue`, using the store's timezone for "today"; running it twice changes nothing. A draft never goes overdue. Paying an overdue invoice in part returns it to `partly_paid`, and the next run marks it overdue again while the balance and the lateness remain. Sending (email, PDF) arrives with the next task.

## Creating an invoice

All routes need the `services` permission (`read` for the two GETs, `write` for the rest) and every write is audited.

- `POST /api/invoices/from-quote` with `{ quoteId, depositCents?, dueDate? | dueDays?, status?, notes? }` accepts a quote. The invoice copies the quote's frozen lines and totals (the customer accepted that price, so nothing is repriced), moves the quote to `accepted`, and emits `quote.accepted`. A quote can be converted once: a second attempt is refused with 409, even when two arrive together. Rejected, cancelled, completed and expired quotes are refused. `depositCents` does not record a payment: the response carries `depositDue` (dollars) as a request to collect, to be recorded through the payments route. It cannot exceed the quote total.
- `POST /api/invoices` with `{ customerId?, items, dueDate? | dueDays?, status?, notes? }` creates a standalone invoice. `items` has the same shape as quote items and is priced by the server through the same code as quotes; any client price or total is ignored. Open prices and gift cards are refused.

The due date defaults to 30 days after the issue date.

## Payments

`POST /api/invoices/:id/payments` with `{ method, amountCents, reference? }`.

- Methods: `cash`, `card` (record the processor's or terminal's reference; nothing is charged here), `zelle`, `other`. The tender shape is checked with `validateTender`.
- `store_credit` and `gift_card` are refused. They need a ledger redemption, which must happen in the same transaction as the payment; that is not wired to invoices yet.
- A payment cannot exceed the balance. The invoice row is locked while the balance is read, so two payments that each fit alone cannot both be accepted. The database also refuses `paid_cents > total_cents`.
- Void and paid invoices take no payments. A payment on a `draft` or `sent` invoice is a deposit and is allowed.
- Invoice payments are collections against an invoice, not new sales. They are not part of sales or revenue reports and create no order.

### Cash at a register

A payment is attached to a register only when the request names one with the same headers checkout uses (`X-Register-Token` or `X-Register-Id`); there is no default register for back-office payments. A cash payment at a register that does not accept cash is refused. If that register has an open drawer session, the payment stores `register_id` and `drawer_session_id`, and expected drawer cash (float + cash orders - change + cash invoice payments in that session) includes it, so closing the drawer reconciles. Card, Zelle and other payments never touch the drawer.

## Voiding

`POST /api/invoices/:id/void` works only on an invoice with no payments, and is final.

## Reading

`GET /api/invoices?status=&customerId=&limit=&offset=` lists newest number first with `meta` (`total`, `limit`, `offset`, `hasMore`). `GET /api/invoices/:id` returns the lines, the payments and `balanceDue`.

## Webhook events

`invoice.created`, `invoice.paid` (when fully paid), `invoice.voided`, `quote.accepted`. See [webhooks](webhooks.md).

## Retention

Invoices outlive what they reference. Deleting a customer, quote, order, register or user sets that reference to null and never blocks the delete; "reset database" in development clears invoices with everything else. Lines keep product and service ids without foreign keys, as a frozen record.

## Screens

### Quotes (`/admin/quotes`)

Open a quote and go to the Workflow tab.

- **Send** and **Download PDF** call `POST /api/quotes/:id/send` and `GET /api/quotes/:id/pdf`. After Send the screen shows the server's `emailStatus`; a quote only becomes `sent` when the email really went out, so with no email configured it stays draft and the screen says so.
- **Convert to invoice** (draft, sent or accepted quotes) calls `POST /api/invoices/from-quote`. Type a deposit in dollars to request one; the screen sends it as `depositCents` and shows the `depositDue` the server returns. A deposit is a request: nothing is recorded until a payment is. Converting accepts the quote, so "accept with a deposit" is this button; accepting without an invoice is the existing "Mark as Accepted".
- **Pay now at the register** (accepted quotes whose lines are all products) opens the register with the quote's products, variants, quantities, notes and options in the cart. No price is carried over: the cart is priced by the server's cart quote, and checkout prices it again. When the sale is saved the quote is marked completed. A quote with a service line cannot be sold on an order, so it is billed by invoice instead.

### Invoices (`/admin/invoices`)

Needs `services` read to open; recording payments, sending and voiding need `services` write. The list filters by status and pages 25 at a time. Opening an invoice shows its lines, payments, total, paid and balance due. Record a payment with a method (cash, card, Zelle, other), an amount in dollars (sent as integer cents) and an optional reference; a payment over the balance is refused and the server's message is shown. Void is disabled once any payment exists. Send and Download PDF work as on quotes.

### Taking an invoice payment at the register

On the Services counter (`/services`), "Pay an invoice" finds an invoice by number: `INV-000123` or just `123` (`GET /api/invoices?number=123`). It shows the balance due and the same payment form. The request carries the device's register headers, so a cash payment at a register with an open drawer is counted in that drawer's expected cash.

# Pickup at the counter

Orders that arrive through the [inbound endpoint](./inbound-orders.md) are handled at the register on the **Pickup** screen (the Pickup button on the register, or `/pickup`). It needs **Settings, Features, Pickup**; while that is off the screen's data calls answer 404 and the button is hidden.

## Finding an order

Type in the search box and press Find. The box matches:

- the six character **pickup code** (exact, any case);
- part of the customer's **name**;
- a run of at least four **phone digits**, however the number is typed.

With nothing typed the screen lists what is waiting: orders that are Ready, Awaiting pickup, or Picked up but not yet Completed. A search covers every open order, including new and confirmed ones.

**Pickup codes are not unique.** Two orders can share one. A search therefore always shows every match, never just the first, and says how many there are. Check the name and the items before handing one over. Lists show at most 50 orders.

## Status steps

| From | Can move to |
|------|-------------|
| New (`SUBMITTED`) | Confirmed, Ready |
| Confirmed | Ready |
| Ready | Awaiting pickup, Picked up |
| Awaiting pickup | Picked up |
| Picked up | Completed |

The server checks every move: a move not in the table is refused with 409, and so is a move on an order someone else already changed. Moves need the `orders` write permission and each one is written to the audit log. Canceling and refunding are not available here, because they have to put stock and money right; handle those through returns.

**Mark picked up** moves the order to Picked up and then Completed. Handing over an unpaid order is refused (`PAYMENT_REQUIRED`).

## Customers are told when it is ready

Moving an order to Ready sends the `pickup_ready` template (edit it under Admin, Templates) by email when the order has an email address, and by text when SMS is switched on, the order has a phone number and the customer has not opted out. A failed message is logged and never blocks the move.

## Unpaid orders

An order the customer pays for at pickup shows **Unpaid** and has no Mark picked up button. Press **Take payment**, choose how the customer is paying and confirm.

- The amount is the order's own total, set by the server when the order arrived. The screen cannot change a price, and the server refuses a tender that does not add up to its figure.
- Cash asks for the amount handed over and works out change. Cash is counted in this register's open drawer, and the sale is attributed to this register and cashier.
- Other, store credit and gift card need the confirmation or code. Your own payment types (Zelle, Venmo...) show as buttons under the method list and ask for the reference the type needs. Store credit and gift card balances are spent in the same step.
- **Card** is offered only when this register has a card terminal (or the store has card payments on). Choose Card and press **Charge card**: the order total is sent to the register's reader and the screen waits. The order is marked paid only when the charge is approved; a decline, a timeout or a pending charge leaves it unpaid and you can try again. The charge is tied to the order, so one approved charge pays it once, and paying an already paid order is refused. Card must be the only payment on the order.
- Once paid, the order shows Paid and can be handed over. Paying twice is refused.

An order flagged *sender charged a different amount* was paid outside with a different total than ours; have a manager look at it before handing it over.

## Cancelling an order

`POST /api/pickup/orders/:id/cancel` cancels an order in any status before Picked up. It needs the same permission as returns (returns, write) and is audited. Stock goes back on the shelf and the order becomes `CANCELED`.

- **Unpaid:** cancelled, nothing to refund. A card charge still waiting on the reader is cancelled with it; a charge the customer already approved but that was never applied to the order is refunded.
- **Paid at the counter:** refunded to the original tender. Card goes back through the terminal for exactly the captured amount (the charge must match what was recorded, or the cancel is refused); cash, other and your own payment types are recorded as refunded (against the same type) so the money is handed back by the cashier. Orders paid with store credit, gift card or membership credit are refused: refund those from the returns desk.
- **Paid by the sender** (`external_paid_cents`): cancelled with no local refund. The event carries `refund: "external"` so the web shop refunds the customer.
- Cancelling twice is safe. A repeat answers 200 with `alreadyCancelled: true`, and two requests at once refund once (the second gets a 409 `CANCEL_IN_PROGRESS`). If the card refund fails the order stays open and the cancel can simply be retried; the refund carries a fixed key, so it pays out once.
- Partial refunds are not supported. After Picked up, use a return.

## Reports

Receipts (Admin, Receipts) has a **Source** column and a **Source** filter. Type `instore` for register sales only, or the sender's name (for example `shop`) for orders from that sender. The filter applies when you press Search.

## Webhooks

Each move emits `order.status_changed` with the order id, source, external id, pickup code, `from`, `to` and `paid`. A cancel adds `refund` (`none`, `store` or `external`). No customer details are included. See [webhooks.md](./webhooks.md).

Check your local rules on what you must tell a customer about their order and what you keep.

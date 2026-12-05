# Kitchen displays

StewardPOS has no kitchen screen of its own. A kitchen display, or any other app that prepares orders, can be fed by subscribing to the `order.created` webhook.

## Set up

1. Under **Admin, Webhooks**, add a subscription for `order.created` pointing at the display's address. See [webhooks.md](webhooks.md) for the address rules (a display on your LAN must be on the allow list) and for verifying the `Steward-Signature` header.
2. Ignore events whose `id` you have already handled; deliveries are retried.

## What arrives

Each sale, from a register or from [an inbound order](inbound-orders.md), sends one event. Use these fields:

- `lines`: what to make. Each has `name`, `quantity`, `modifiers` (`[{ "name": "Oat milk" }]`) and `note` (free text from the order, or null).
- `source`: `pos` for a register, otherwise the web shop or app that sent it. Show it as a label.
- `pickupCode` and `customer.name`: what to call out at the counter. Both can be null.
- `paid`: false means collect payment at pickup.
- `fulfillmentStatus`: `SUBMITTED` for new pickup orders, null for register sales.

The event carries no cost, margin, staff or card details. Amounts are in dollars, as in every other order event; a kitchen usually ignores them.

```json
{
  "orderId": "7b0c…",
  "source": "pos",
  "fulfillmentStatus": null,
  "pickupCode": null,
  "paid": true,
  "customer": { "name": null },
  "lines": [
    { "name": "Latte", "quantity": 2, "modifiers": [{ "name": "Oat milk" }], "note": "extra hot", "lineTotal": 10 }
  ]
}
```

## Limits

- The event says an order was created. It does not tell the display when an order is changed or refunded; subscribe to `order.refunded` for returns.
- Nothing is sent back to the register when a ticket is bumped. Marking an order ready is done in StewardPOS.
- Order notes are free text typed by staff or customers; show them as plain text, never as HTML.

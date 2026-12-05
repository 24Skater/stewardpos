# Inbound pickup orders

A web shop or delivery app can send an order to the store to be picked up at the counter. Turn on **Settings, Features, Pickup** first; while it is off the endpoint answers 404.

## Set up

1. Under **Admin, API Keys**, create a key with only the **Inbound orders** scope (`orders:inbound`). That scope can post orders and nothing else: the key cannot read the catalog, customers or reports. A session login, or a key without the scope, gets 403.
2. Give the key to the sender. Calls are limited per key (300 per 15 minutes by default, `RATE_LIMIT_MAX_INBOUND_ORDERS`); over the limit the answer is 429.

## Sending an order

`POST /api/inbound/orders` with the header `X-API-Key: <key>`:

```json
{
  "externalSource": "shop",
  "externalId": "A-1001",
  "customer": { "name": "Ada", "email": "ada@example.com", "phone": "555 010 2000" },
  "lines": [
    { "sku": "TEE-M", "quantity": 2 },
    { "productId": "…", "variantId": "…", "quantity": 1, "modifierOptionIds": ["…"] }
  ],
  "paid": { "amountCents": 2200, "reference": "ch_123" }
}
```

- Each line names a `sku` (a variant's exact SKU, which must be unique) or a `productId` with an optional `variantId`. Up to 50 lines, quantity 1 to 999.
- `campaignId` (optional) tags the order with a fundraiser. It must be open for new sales; an unknown or another organization's id is a 400. See [campaigns.md](./campaigns.md).
- `paid` is required: an object when the sender already took payment, `null` when the customer pays at pickup.
- Unknown fields are refused. There is no field for a price, tax or total; if you send one the request fails.

The server prices every line from the catalog (variant price, modifiers, tax rules), checks the product, variant and options are for sale and in stock, and takes stock off through the same path as a till sale. The answer is the order, with `fulfillmentStatus` `SUBMITTED` and a six character `pickupCode`.

## Payment

- `paid` given: one payment of method `other` is recorded, for the amount the sender says it charged, with its reference. No card is charged here. If that amount differs from the server's total the order is kept and flagged `priceMismatch: true`; both figures are stored (`total` is the server's, `externalPaidCents` is the sender's). Review flagged orders by hand.
- `paid` null: the order is unpaid (`paid: false`) with no payment row.

## Retries

`externalSource` plus `externalId` identifies an order. Posting it again, even at the same moment, never makes a second order or takes stock twice: you get the original order back with status 200 (the first call is 201) and `"replayed": true`. A retry with different lines still returns the original; the lines are not compared.

Each new order is audited, and emits the usual `order.created` webhook event, which includes `externalSource`, `externalId` and `pickupCode`. Taxes and totals follow your own tax settings; check your local rules.

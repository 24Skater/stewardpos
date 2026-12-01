# Online store adapters

Status: planned, not built. This page describes what exists today and where adapters would fit.

## What exists

An online store can already send orders to StewardPOS with `POST /api/inbound/orders` and an API key with the Inbound orders scope. See [inbound-orders.md](inbound-orders.md). The store, or a small script in between, builds the request itself. Nothing in StewardPOS talks to any store platform.

## What an adapter would do

A planned adapter is a small separate service per platform (a hosted store builder, an open-source shop plugin, an auction marketplace, or your own storefront). It would:

1. Receive the platform's own order notification.
2. Map each line to a StewardPOS `sku`, and set `externalSource` to the platform and `externalId` to its order number, so a retry never doubles an order.
3. Post to `/api/inbound/orders`, with `paid` set from the platform's payment state.
4. Listen to the `order.created` webhook (see [webhooks.md](webhooks.md)) to learn the `pickupCode`, and send it back to the customer.

Open questions before building: how a platform's tax and shipping lines map (inbound orders are repriced from the catalog, so a difference shows as `priceMismatch`), and how inventory counts flow back to the store.

None of this is implemented; do not rely on it.

# Webhooks

## Outbound events

StewardPOS records an event in the same database transaction as the change that caused it, then delivers it to subscribed URLs in the background. A slow or unreachable receiver never delays a sale.

## Events

| Type | When |
|------|------|
| `order.created` | A sale is completed |
| `order.refunded` | A return or refund is recorded |
| `order.status_changed` | A pickup order moves to a new fulfillment status (order id, source, external id, pickup code, from, to, paid, plus `refund` of `none`, `store` or `external` on a cancel; no customer details) |
| `subscription.renewed` | A membership period was billed (subscription, plan, customer, invoice id, total in cents) |
| `subscription.past_due` | A membership stayed unpaid after the last reminder |
| `subscription.cancelled` | A membership was cancelled |
| `purchase_order.sent` | A purchase order is sent to its vendor |
| `purchase_order.received` | A purchase order is received in full |
| `gift_card.issued` | A gift card is issued (never includes the code) |
| `gift_card.redeemed` | Part or all of a gift card balance is spent |
| `gift_card.voided` | A gift card is voided |
| `loyalty.earned` | Loyalty points are earned on a sale (customer, order, points, balance, tier) |
| `loyalty.redeemed` | Loyalty points are redeemed against a sale |
| `customer.created` | A customer record is created |
| `invoice.created` | An invoice is created, from a quote or standalone |
| `invoice.paid` | An invoice is paid in full |
| `invoice.voided` | An invoice is voided |
| `quote.accepted` | A quote is accepted and converted to an invoice |

## Envelope

```json
{
  "id": "event uuid",
  "type": "order.created",
  "createdAt": "2026-01-01T12:00:00.000Z",
  "orgId": "organisation uuid",
  "data": {}
}
```

The `id` is stable across retries; use it to ignore duplicates.

## order.created data

The data is the order as the API returns it (amounts in dollars, `tipCents` and similar fields in cents), plus a stable set of fields meant for kitchen displays and online stores:

| Field | Meaning |
|-------|---------|
| `orderId` | The order id |
| `source` | `pos` for a register sale, otherwise the sender's `externalSource` |
| `externalSource`, `externalId` | The sender's identifiers, or null |
| `fulfillmentStatus` | `SUBMITTED` and so on for pickup orders, null for register sales |
| `pickupCode` | Six character code the customer quotes at pickup, or null |
| `paid` | false when the customer pays at pickup |
| `customer.name` | Name only; build against this, not the older `customerEmail` and `customerPhone` fields, which are removed for endpoints with customer contact data switched off |
| `card` | `{ brand, last4, reference }` for a card sale, otherwise null. See "Verifying and protecting webhook data" |
| `campaign` | `{ id, name }` of the fundraiser the sale is tagged with, or null. See [campaigns.md](./campaigns.md) |
| `lines` | `kind` (`item`, or `donation` for a donation line you may ignore or route), `name`, `quantity`, `modifiers` (`[{ "name" }]`), `note` (or null) and `lineTotal` in dollars |

```json
{
  "orderId": "7b0c…",
  "source": "shop",
  "externalSource": "shop",
  "externalId": "A-1001",
  "fulfillmentStatus": "SUBMITTED",
  "pickupCode": "K7M2QX",
  "paid": false,
  "customer": { "name": "Ada" },
  "lines": [
    { "name": "Latte", "quantity": 2, "modifiers": [{ "name": "Oat milk" }], "note": "extra hot", "lineTotal": 10 }
  ],
  "total": 10.8
}
```

(The example is trimmed; the older order fields such as `total`, `taxTotal` and `items` are still sent.) New fields may be added over time, so ignore fields you do not know. See [kitchen-integration.md](kitchen-integration.md) and [ecommerce-adapters.md](ecommerce-adapters.md).

## Verifying and protecting webhook data

`order.created` carries the customer's email and phone (`customerEmail`, `customerPhone`) and a `card` summary. Treat them as personal data.

**Card data.** Only `card.brand`, `card.last4` and `card.reference` (the processor's transaction reference) are ever sent, on `order.created` and on every other event. A full card number, expiry, security code, cryptogram and authorization code are never in a payload. `card` is null for a sale paid another way. The older `cardReceipt` and `cardAuthCode` fields are no longer sent; `cardTransactionId` is unchanged.

**Customer contact data per endpoint.** Each subscription has "Include customer email and phone" (Admin, Webhooks; `includeCustomerContact` in the API). It is on for every subscription that existed before and on by default for new ones. Turn it off and `customerEmail`, `customerPhone` and any other `email` or `phone` field are removed from that endpoint's payloads. Send contact data only to systems that need it.

**https.** On a hosted store an endpoint that receives contact data must be `https://`: creating or updating one otherwise is refused with a validation error, and a delivery to an existing one is marked dead without being sent. On a standalone install `http://` is allowed (it is only accepted for hosts in the webhook allow-list) and the response carries a `warning` field; the Webhooks screen shows it.

**Signature.** Each request carries `Steward-Signature: t=<unix seconds>,v1=<hex>`, where `v1` is the HMAC-SHA256 of `t + "." + raw request body`, keyed with the subscription secret. The timestamp is part of what is signed, so a captured request cannot be replayed with a new time. Reject a request whose `t` is more than 5 minutes from your clock, and compare signatures in constant time.

**Rotating the secret.** For 24 hours after a rotation the header carries two `v1=` values, one for the new secret and one for the old. Accept the request if either matches, then switch to the new secret.

```js
const crypto = require('crypto');

const TOLERANCE_SECONDS = 300;

// rawBody must be the exact bytes received (a Buffer or string), not re-serialised JSON.
function verify(secret, header, rawBody, nowSeconds = Math.floor(Date.now() / 1000)) {
  const parts = header.split(',').map((p) => p.split('='));
  const t = Number(parts.find(([k]) => k === 't')?.[1]);
  if (!Number.isFinite(t) || Math.abs(nowSeconds - t) > TOLERANCE_SECONDS) return false;

  const expected = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest();
  return parts.some(([k, v]) => {
    if (k !== 'v1' || !/^[0-9a-f]{64}$/.test(v)) return false;
    return crypto.timingSafeEqual(Buffer.from(v, 'hex'), expected);
  });
}
```

**Logs.** Steward never writes a payload body to its logs or to the delivery history. The Deliveries tab keeps the event id, endpoint, status, attempts, HTTP status and a short error. Keep your own logs free of request bodies too.

## Retries

A delivery succeeds on any 2xx within 3 seconds. Otherwise it is retried:

| Failure | Wait before next attempt |
|---------|--------------------------|
| 1st | 1 minute |
| 2nd | 5 minutes |
| 3rd | 30 minutes |
| 4th | 2 hours |
| 5th | 12 hours |
| 6th | none, the delivery is marked `dead` |

## Managing subscriptions

Admin, Webhooks. Each subscription has a URL and the events it receives. The signing secret is shown once, when the subscription is created or rotated; copy it then. The Deliveries tab lists attempts by status and can redeliver any of them.

## Allowed addresses

URLs must use https and must not resolve to a loopback, link-local, private (RFC 1918), CGNAT or unique-local address. This is checked when the subscription is saved and again before every send, and redirects are not followed.

To send to a sibling app on your LAN, add its exact `host:port` to `settings.providers.webhookAllowlist`, for example `["192.168.1.50:8080", "pos-hub.lan:8443"]`. Allow-listed hosts may use plain http. The port is part of the match, and port 80 or 443 applies when the URL names none. Check your local rules and network policy before opening a LAN address.

## Inbound callbacks

Providers report events to StewardPOS at `POST /api/webhooks/:orgId/:provider`. Each organization has its
own URL, and Admin > Webhooks shows the ones for the store you are signed in to. Give each provider its own
store's URL: the signature is checked with that store's secret, and nothing is read from or written to any
other store.

The older `POST /api/webhooks/:provider` still works and always means the default organization, so a
single-shop install keeps its existing URLs.

An organization id that is not a UUID, or that does not exist, gets the same 404 either way, so a
malformed id and an unknown one cannot be told apart. Ids are random UUIDs and cannot be guessed, but whoever
holds a real id can tell that the organization exists, because requests to it get a different answer. Twilio
signs the full URL, so register the per-organization URL with Twilio exactly as shown, and set `PUBLIC_BASE_URL`
so the signed URL comes from your configuration and not from the request's Host header. Event ids are
deduplicated per organization: the same
provider event id arriving at two organizations is handled once in each.

Each request is handled in this order:

0. An unknown organization gets 404 (per-organization URL only).
1. An unknown `:provider` gets 404.
2. A provider with no signing secret configured gets 503. Unverified events are never accepted.
3. A bad or missing signature gets 400, and nothing is stored.
4. The event is recorded in `webhook_events` by its id. A redelivery is acknowledged
   with `{"duplicate": true}` and not handled again.
5. The provider's handler runs. A handler failure is recorded on the event row and the
   response is still 200, because the event is already claimed and a retry cannot help.

Signatures are checked against the exact bytes received, so the route is mounted with a
raw body parser ahead of the JSON one.

To add a provider, implement `InboundHandler` (`backend/src/webhooks/registry.ts`) and
call `registerHandler()` next to the Stripe registration in `api/routes/webhooks.ts`.
Event ids share one table, so use provider-prefixed ids if a provider's own are not unique.

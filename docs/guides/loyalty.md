# Loyalty

Points for customers who buy, off by default. Turn on the `loyalty` feature and pick a provider in settings:

```json
{ "features": { "loyalty": true }, "providers": { "loyalty": "internal" } }
```

| Provider | What it does |
|----------|--------------|
| `internal` | Keeps a points ledger in StewardPOS. |
| `external` | Points live in another system. StewardPOS only stores the customer's id there (`PUT /api/loyalty/customers/:id/external-id`) and never earns, redeems or writes points. |
| `off` (or unset) | Nothing is earned, and a redemption is refused. |

## The program (internal)

One program per store, set with `PUT /api/loyalty/program` (`discounts.write`, audited):

- `pointsPerDollar`: points earned per $1 of net sales.
- `pointsRedemptionRate`: points that are worth $1 when spent.
- `minPointsRedemption`: the smallest redemption.
- `tiers`: `[{ "name": "Gold", "minPoints": 1000, "multiplier": 2 }]`. A tier is reached on lifetime points earned, and its multiplier applies to the next sale.

## At the register

Send `loyalty: { customerId, redeemPoints? }` on `POST /api/orders/quote`, `POST /api/orders` and `POST /api/terminal/charge`.

- **Redeeming.** The server works out what the points are worth from the program, checks the balance and the minimum, and takes it off before tax like any other discount. The client cannot name an amount. Points worth more than what is left to pay are refused.
- **Earning.** After the sale is saved the server credits `floor(net sales x pointsPerDollar x tier multiplier)`. Net sales are the total less tax, tip and gift cards sold, so a redemption lowers what is earned. An order earns once.
- **Order of events.** The redeemed points are debited inside the order's own transaction, with the account row locked. If another register already spent them, the sale is refused with a 409 (`LOYALTY_INSUFFICIENT_POINTS`) and nothing is saved, so a discount is never given without a debit and two registers cannot spend one balance. Earning runs after the sale is saved and never fails it.

## Refunds and expiry

- Processing a refund takes back earned points in proportion to the refund over the order total, never more than was earned in total and never more than the customer still has. Points spent on a redemption are not given back.
- `config.loyaltyPointsExpireMonths` (1 to 120, or null for never) clears the whole balance of an account that has earned nothing for that long. A daily job runs it. Expiry rules differ by place: check your local rules before turning it on.

## Events

`loyalty.earned` and `loyalty.redeemed`, with customer id, order id, points, balance and tier. See [webhooks.md](./webhooks.md).

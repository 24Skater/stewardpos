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

## Screens

- **Program (admin).** Loyalty, in the admin menu (shown while the `loyalty` feature is on; `discounts.write`). Edit the name, earn rate, redemption rate, minimum and tiers. With the provider `off` or `external` the screen only explains what that mode does.
- **Register.** After a customer is picked on the Customer tab, the internal provider shows their points, tier and a Redeem box (a whole number, at least the program minimum, no more than the balance). The quote is asked again with `loyalty: { customerId, redeemPoints }`, and the cart shows a "Loyalty points" line with the figure the server quoted. The browser never works out what points are worth. The same `loyalty` object goes with the sale and the card charge. A picked customer is sent without `redeemPoints` so the sale still earns. With the provider `external` or `off` nothing is shown or sent.
- **If the points are gone.** A redemption the quote refuses (balance, minimum, more than is owed) is explained beside the Redeem box and removed. A 409 `LOYALTY_INSUFFICIENT_POINTS` at checkout means another register spent them: the sale is not saved, the redemption is dropped, the balance is read again and the cashier redeems again.
- **External member id.** In external mode the customer form (Admin, Customers, Edit) has a Loyalty member id field with its own Save button (`PUT /api/loyalty/customers/:id/external-id`).

## Adding another provider (for example Square Loyalty)

Providers are adapters of `LoyaltyPort` (`backend/src/loyalty/LoyaltyPort.ts`): `lookup`, `quote`, `redeem`, `earn` and `reverse`, plus a `mode`. To add one, implement the port, return it from `loyaltyFor` in `backend/src/loyalty/index.ts` for a new `providers.loyalty` value, and report `mode` and `enabled` from `lookup`. The screens are driven by `GET /api/loyalty/customers/:id` and `GET /api/loyalty/program`. The register shows Redeem only for `mode: "internal"`, so a provider that prices and spends points itself needs that check widened. Nothing in the register prices points: the adapter's `quote` is the one source of the discount.

## Events

`loyalty.earned` and `loyalty.redeemed`, with customer id, order id, points, balance and tier. See [webhooks.md](./webhooks.md).

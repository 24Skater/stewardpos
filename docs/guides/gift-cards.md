# Gift cards

A cents ledger per card. Off by default. This page covers the ledger and service layer (T-19) and checkout, selling, lookup and refunds over HTTP (T-20). Register and admin screens come in T-21 and will extend it.

## Turn it on

1. Settings, Features: switch on `giftCards` (stored as `settings.features.giftCards`). With it off, issue, reload, void and redeem refuse and the expiry sweep does nothing.
2. Optional, in `settings.config` (validated on save): `giftCardExpiryMonths`, a whole number from 1 to 120, or `null` (the default) for cards that never expire.

## Expiry is regulated

Expiry of gift-card balances is regulated in many US states, and some forbid it or set a minimum term. Check your local rules before setting `giftCardExpiryMonths`. The default is no expiry.

## How it works

- `gift_cards` holds the card (hash of the code, last four, status `active`, `void` or `expired`, optional `expires_at`). `gift_card_ledger` holds every movement. There is no balance column: the balance is always the sum of the card's ledger.
- Ledger `amount_cents` is signed. `issue` and `reload` are positive; `redeem`, `void` and `expire` are negative; `adjust` may be either. The database enforces the sign for each kind.
- A code is 16 characters from an alphabet without 0, O, 1, I, L (or U), generated with `crypto.randomInt`. The last character is a check character (Luhn mod N), so a single mistyped character is rejected before any lookup. Input is uppercased and stripped of spaces and dashes first.
- Only a SHA-256 hash of the code and its last four characters are stored. The plaintext code is returned once, by `issue`, and is never persisted, logged, audited or sent in an event. A lost code cannot be recovered: void the card and issue a new one.
- Redeeming locks the card, re-reads the balance and refuses to go below zero, so two registers cannot spend the same balance. A void, expired or past-`expires_at` card cannot be redeemed or reloaded.
- A card can be voided only while it has no redemptions; voiding writes off the remaining balance. The expiry sweep (hourly, in the server) writes an `expire` row for the remaining balance of cards past their date.
- Audit entries are written for issue, reload and void. Webhook events: `gift_card.issued`, `gift_card.redeemed`, `gift_card.voided` (see `docs/guides/webhooks.md`).

## Paying with a gift card

Send the code as a payment: `{ "method": "gift_card", "amount": 12.00, "reference": "<code>" }` in `payments` on `POST /api/orders`. The amount can be less than the balance, and the rest of the sale goes to other tenders (cash, card, store credit), so gift card plus cash and gift card plus card both work. Codes are matched after uppercasing and removing spaces and dashes.

- The redemption is a `redeem` ledger row written inside the order's own transaction, with the order id on it. The card is locked and its balance re-read there, so if it no longer covers the amount (another register spent it first, or it was voided or expired) the whole order fails with a 4xx and rolls back: no order, no stock change, no ledger row. Two checkouts cannot overdraw one card.
- The payment row stores the card id as its `reference`, never the code. The order response lists `giftCardsRedeemed` (card id, last four, remaining balance) for the receipt.
- Card terminal: add `giftCardCode` to `POST /api/terminal/charge`. The reader is charged the total minus store credit minus the gift card's share (the lesser of its balance and what is left); the response shows `giftCardCents`. The charge only reads the balance. The card is redeemed once, when the till then creates the order, which must carry a gift card payment for that share and a card payment equal to what was charged (the same check that already guards store credit). A charge that is abandoned or retried never spends the card. If the card is spent elsewhere between the charge and the order, the order is refused and the payment attempt stays open on the reconciliation list, as with store credit.

## Selling a gift card

Send `giftCards: [{ "amountCents": 5000 }]` next to `items` on `POST /api/orders`, `/api/orders/quote` and `/api/terminal/charge`; a cart may hold only gift cards. The amount is 1 cent to $10,000. The server prices it: it is never taxed, never discounted (a discount applies to the other lines only and is not based on the card), and not part of a tip base.

- It is a liability, not revenue: `orders.gift_card_sold_cents` (migration 047) is subtracted from gross and net in the sales reports, as tips are, and the line is left out of top products. Revenue shows up when the card is redeemed against a sale.
- The card is issued inside the order transaction (an `issue` ledger row carrying the order id), so a paid sale always has its card and a failed sale has none. The plaintext code is returned once, in `giftCardsIssued[].code` of the create-order response, for the receipt. It is not stored, logged, audited or put in an event.
- A gift card cannot pay for a gift card. A sold card line cannot be returned; void the card instead (possible only while nothing has been redeemed).

## Lookup and admin routes

All under `/api/gift-cards`, all behind the `giftCards` feature.

| Route | Who | What |
| --- | --- | --- |
| `POST /lookup` `{ code }` | `orders.write` (cashier) | Balance, last four, status, expiry. Never the code or hash. Rate limited per IP. |
| `POST /` `{ amountCents }` | `discounts.write` (manager, admin) | Issue a card outside a sale. Gives value away, so it is the same permission as ad-hoc discounts. Audited; the code is returned once. |
| `POST /:id/reload` `{ amountCents }` | `discounts.write` | Add value to an active card. Audited. Selling a reload through checkout is not built; a reload here is a direct manager action. |
| `POST /:id/void` | `discounts.write` | Write off the balance of a card with no redemptions. Audited. |

## Wrong codes are locked out

Five bad codes (a bad check character or a code nobody holds) within 15 minutes lock the caller for 15 minutes. A caller is a register and an IP, counted separately; either being locked refuses the request with a 429 and a message, even for a correct code. The same limit covers lookup and checkout, so paying with guessed codes is not a way around it. Successes do not reset the count. The counters are in the server's memory: a restart clears them, and a deployment with several API instances gives each instance its own budget. A lookup rate limit (`RATE_LIMIT_MAX_GIFT_CARD_LOOKUPS`, default 60 per window per IP) sits in front.

## Refunds

Process a return's refund with `refundMethod: "gift_card"`. The refund is put back on the gift card or cards the original sale was paid with as positive `adjust` ledger rows carrying the order id, filling them in the order they were used, never more than each paid in total across all refunds of that sale. A card that is void or expired cannot take it (refund another way). Other tenders still work as before: refunds here are not split across tenders automatically, the cashier picks the method.

## Not included yet

- No register or admin screens (T-21): the till has no gift card button yet, so these are API-level.
- Store credit from returns is a separate table and is untouched.

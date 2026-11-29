# Gift cards

A cents ledger per card. Off by default. This page covers the ledger and service layer (T-19); checkout, HTTP routes and screens come in T-20 and T-21 and will extend it.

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

## Not included yet

- No HTTP routes, lookup endpoint or screens (T-20, T-21).
- Selling a gift card at the register (a non-taxable line kept out of revenue) and paying with one at checkout are not wired yet. Store credit from returns is a separate table and is untouched.

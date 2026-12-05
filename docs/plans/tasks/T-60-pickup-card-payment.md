# T-60 Card payment at pickup

Tier: sonnet. Review: Y (payments). Branch: feat/T-60-pickup-card. Depends: T-34. Source: owner decision 10.

`POST /api/pickup/orders/:id/pay` accepts card through the existing terminal charge flow (TerminalPort, the same path the register uses), as well as cash and the other tenders. The Pickup screen pay form offers Card when a terminal is configured for the register. The order is marked paid only on a succeeded charge outcome; a pending or failed outcome leaves it unpaid. Idempotent per order.

## Tests
Card success marks paid once; a decline leaves it unpaid; no terminal configured hides Card; the two-org absence test still holds.

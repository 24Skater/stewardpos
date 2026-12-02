# T-61 Cancel and refund pickup orders

Tier: sonnet. Review: Y (refunds). Branch: feat/T-61-pickup-cancel. Depends: T-34, T-60. Source: owner decision 11.

- Cancel an unpaid pickup order in any status before PICKED_UP: status CANCELLED, inventory released, `order.status_changed` event.
- Cancel a paid pickup order: refund through the existing refund path to the original tender (card through the terminal refund, cash or other recorded), then CANCELLED. Partial refunds are out of scope.
- Inbound orders paid externally (`external_paid_cents`) are cancelled without a local refund, and the event says so, so the web shop refunds.
- Permission: the same as returns. Audited.

## Tests
Unpaid cancel; a paid cash cancel refunds; a paid card cancel calls the terminal refund once; an externally paid cancel does not refund; no cancel after PICKED_UP.

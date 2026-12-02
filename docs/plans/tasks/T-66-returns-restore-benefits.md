# T-66 Returns give back membership benefits

Tier: sonnet. Review: Y (refunds, ledger). Branch: feat/T-66-returns-benefits. Depends: T-37. Source: owner decision 15.

Returning an item that was free under a membership gives the usage back for that period, if the period is still current. Refunding a sale paid with membership credit puts the credit back on the ledger as a `refund` row linked to the return. Both happen inside the return's transaction and are idempotent per return line.

## Tests
A returned free item restores usage; a refunded credit-paid sale restores credit once; a return in a later period does not restore the old period's usage.

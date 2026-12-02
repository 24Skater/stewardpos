# T-65 Membership credit at the register

Tier: sonnet. Review: Y (tender). Branch: feat/T-65-membership-credit-tender. Depends: T-37. Source: owner decision 14.

The register payment screen offers "Membership credit" when the picked customer has an active membership with credit left. The amount is capped at the lower of the balance and the amount due, and it sends the `membership_credit` payment the API already accepts. Split tender with other methods works. The badge balance refreshes after the sale.

## Tests
Shown only with credit; capped at the balance; split with cash; the server overdraw error is shown.

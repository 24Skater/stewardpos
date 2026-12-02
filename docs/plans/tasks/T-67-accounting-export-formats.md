# T-67 Accounting import formats

Tier: sonnet. Review: Y (accounting). Branch: feat/T-67-export-formats. Depends: T-39. Source: owner decision 17.

Beyond the generic journal CSV from T-39, export the same daily summaries in formats that import directly: the QuickBooks Online journal entry import CSV, QuickBooks Desktop IIF, and the Xero manual journal CSV. `GET /api/accounting/journal.<format>?from&to`, a format picker on the accounting screen, and step-by-step import instructions per tool in `docs/guides/accounting-exports.md`.

## Tests
Each format balances (debits equal credits per entry) for the T-39 fixture day; a golden file per format.

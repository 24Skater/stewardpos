# T-40 QuickBooks Online adapter

Tier: sonnet. Review: Y (OAuth tokens, accounting). Branch: feat/T-40-qbo. Depends: T-39.

## Files
- New `backend/src/accounting/QuickBooksOnline.ts`: OAuth 2 authorization code flow (`/api/accounting/qbo/connect`, `/callback` with `state`), tokens encrypted with `encryptCredentials`, refresh on 401; `postDailySummary` posts one JournalEntry per business day with a request id of `stewardpos:<org>:<date>` for idempotency; reads chart of accounts for the mapping screen.
- Daily `startJob` posts yesterday once; sync log row; retry failures next run.
- Owner decision 16: each shop connects its own Intuit developer app, tied to its own QuickBooks company. The client id and secret are per org, entered in a guided setup screen and stored encrypted with `encryptCredentials` (not environment variables). The screen shows the exact redirect URI to paste into the Intuit app (the org's own host plus `/api/accounting/qbo/callback`), then "Connect" runs the OAuth flow, and on return the app tests the connection, reads the chart of accounts and pre-fills the mapping. Errors say what to fix ("The redirect URI in your Intuit app does not match").
- How-to guide `docs/guides/quickbooks-setup.md`: create the Intuit app, copy the keys, paste the redirect URI, connect, map accounts, with what each error means.

## Tests
Contract test with `stubSibling` acting as QBO: same day posted twice -> one entry; token refresh path; failure logged.

## Tenancy (V11-TENANCY.md finding 25)
- Also depends on T-51, T-52 and T-57. `/connect` needs a session and sets `state` to an HMAC-signed `{orgId, userId, nonce, exp}`. The browser redirect to `/callback` carries no Bearer token, so the callback verifies `state`, re-checks the org on the system path (`orgExists`, T-51), and stores the tokens inside `runWithOrg(state.orgId)`.
- Hosted: because each shop has its own Intuit app, its redirect URI is its own tenant host, so no shared callback host and no exemption from the T-52 host check are needed. The signed `state` still binds the callback to the org and user that started it.
- The daily post runs as `forEachOrg('qbo-post', ..., { requires: 'active' })`. "Yesterday" is in the org's timezone.

# T-40 QuickBooks Online adapter

Tier: sonnet. Review: Y (OAuth tokens, accounting). Branch: feat/T-40-qbo. Depends: T-39.

## Files
- New `backend/src/accounting/QuickBooksOnline.ts`: OAuth 2 authorization code flow (`/api/accounting/qbo/connect`, `/callback` with `state`), tokens encrypted with `encryptCredentials`, refresh on 401; `postDailySummary` posts one JournalEntry per business day with a request id of `stewardpos:<org>:<date>` for idempotency; reads chart of accounts for the mapping screen.
- Daily `startJob` posts yesterday once; sync log row; retry failures next run.
- Client id/secret in environment (`QBO_CLIENT_ID`, `QBO_CLIENT_SECRET`), not the database.

## Tests
Contract test with `stubSibling` acting as QBO: same day posted twice -> one entry; token refresh path; failure logged.

## Tenancy (V11-TENANCY.md finding 25)
- Also depends on T-51, T-52 and T-57. `/connect` needs a session and sets `state` to an HMAC-signed `{orgId, userId, nonce, exp}`. The browser redirect to `/callback` carries no Bearer token, so the callback verifies `state`, re-checks the org on the system path (`orgExists`, T-51), and stores the tokens inside `runWithOrg(state.orgId)`.
- Hosted: QuickBooks takes a fixed redirect URI, so register one callback host (`QBO_REDIRECT_URI`). That host is exempt from the T-52 host check for `/callback` only. Afterwards the callback redirects the user back to their own tenant host.
- The daily post runs as `forEachOrg('qbo-post', ..., { requires: 'active' })`. "Yesterday" is in the org's timezone.

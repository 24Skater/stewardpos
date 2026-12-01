# T-57 Jobs honour the org's entitlement

Tier: sonnet. Review: Y (billing safety). Branch: feat/T-57-job-entitlements. Depends: T-52. Blocks: T-36, T-38, T-40. Source: [V11-TENANCY.md](../V11-TENANCY.md) finding 20.

## Files
- `backend/src/services/jobs.ts`: `forEachOrg(name, fn, { requires })`, where `requires` is `'any' | 'active'` and defaults to `'any'`, so today's jobs are unchanged.
  - `'active'` skips an org unless `checkEntitlement(orgId, true)` (T-52 `platform/entitlements.ts`) allows writes.
  - Each run logs one line with the number of orgs it skipped.
  - Standalone (no platform client): every org counts as active.
- No current job changes. T-36 renewals, T-38 card charges and T-40 QuickBooks posting pass `{ requires: 'active' }`; their task files say so.

## Tests
- `'active'` skips READ_ONLY and REVOKED orgs and runs ACTIVE ones; `'any'` runs every org.
- Standalone runs every org.
- An entitlement lookup that throws skips that org, logs it, and the other orgs still run.

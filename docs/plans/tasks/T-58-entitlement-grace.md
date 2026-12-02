# T-58 Entitlement grace from the last sync

Tier: sonnet. Review: Y (billing, access). Branch: feat/T-58-entitlement-grace. Depends: T-52, T-57. Source: owner decision 8.

When the console cannot be reached, access follows the last successful sync, not a 15-minute staleness rule.
- The console sync stores `paid_through` (the end of the period already paid) with the cached state. This needs the console contract to send it. If it does not yet, record that as an open item for the console and treat `paid_through` as unknown (fall back to the sync time plus one billing month).
- Console unreachable: an org whose last synced state was ACTIVE stays ACTIVE until `paid_through`, then gets a 14-day grace period (`ENTITLEMENT_GRACE_DAYS`, default 14), still ACTIVE, with an admin banner "We could not confirm your subscription; access continues until <date>". After the grace ends it becomes READ_ONLY, never REVOKED, until a sync succeeds.
- A successful sync always wins: REVOKED or READ_ONLY from the console applies at once.
- Jobs (`forEachOrg(..., { requires: 'active' })`) follow the same rule, replacing the 15-minute cut-off from T-57.
- Standalone is unchanged.

## Tests
Console down with `paid_through` in the future: ACTIVE. Past `paid_through` but inside grace: ACTIVE with banner. After grace: READ_ONLY. Sync returns REVOKED: revoked immediately. Jobs follow the same states.

## Docs
`docs/PLATFORM.md`, `docs/guides/hosted-provisioning.md`. CHANGELOG line.

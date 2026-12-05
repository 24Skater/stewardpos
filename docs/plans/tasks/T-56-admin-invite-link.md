# T-56 First admin by one-time invite link, not an emailed password

Tier: sonnet. Review: Y (credentials). Branch: feat/T-56-admin-invite. Depends: T-52, T-55. Source: [V11-TENANCY.md](../V11-TENANCY.md) finding 19.

## Files
- `backend/src/services/orgProvisioning.ts`: instead of a temporary password, create a one-time set-password token. Store only its hash, with a 72-hour expiry, in a new table `user_invites(id, org_id, user_id, token_hash, expires_at, used_at)` (context default, STANDARDS 5). Mail the link. A replay before use replaces the token. The provisioning response also returns `inviteUrl`, so the console can show the link when mail fails; today it gets a 502 until mail works.
- New `POST /api/auth/invite/accept { token, password }`: look up the token on the system path, then set the password inside `runWithOrg`. The lookup is the only new function in `systemDb.ts` (`findInviteByTokenHash`). Each token works once, and the password policy and lockout apply.
- `must_change_password` (migration 058) stays for passwords an operator resets. The provisioning path stops setting it.
- `docs/guides/multi-tenant.md` records the limit: `users.email` is global, so one person cannot hold accounts in two orgs (admins, cashiers, time-clock volunteers). An owner email already used in another org stays a 409 until T-62 (one person, several organizations, owner decision 12) lands.

## Tests
- A token used twice is refused, an expired token is refused, and a token works only for its own org.
- A failed mail still returns 201 with `inviteUrl`. No password appears in any mail body or log.

## Docs
`docs/guides/hosted-provisioning.md`. CHANGELOG line.

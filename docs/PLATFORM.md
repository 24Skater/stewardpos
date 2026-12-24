# StewardPOS and the Steward platform

For whoever runs the platform console. A standalone shop never needs any of this: with the
`PLATFORM_*` variables unset the app behaves exactly as before.

## What the console calls, and what POS answers

| Console side (steward-platform) | POS side |
|---|---|
| `PROVISION_URL_POS` = `https://<pos-backend>/api/internal/provision` | `backend/src/api/routes/internal.ts` |
| `SERVICE_TOKEN_POS` = `stw_svc_pos_<secret>`, sent as `Authorization: Bearer` | `PLATFORM_SERVICE_TOKEN` (same value), compared in constant time (`services/platform/serviceToken.ts`) |
| `ProvisionRequest` `{ orgId, slug, organizationName, ownerEmail?, branding? }` (`apps/console/src/lib/provisioning.ts`) | `orgId`, `slug`, `organizationName`, `ownerEmail` are used; `branding` is ignored |
| Host `{slug}-stewardpos.app.<root>` (`PRODUCT_HOST_LABELS.pos`, edge `@pos` matcher) | `PLATFORM_ROOT_DOMAIN=<root>`; `services/platform/domain.ts` |
| `GET /v1/orgs/:orgId/entitlements` (EdDSA JWT + JWKS) | `PLATFORM_CONSOLE_URL`; vendored client in `services/platform/client.ts` |

The console treats any 4xx but 429 as permanent and retries 5xx with backoff. POS follows that:

| Status | Body `error` | Meaning |
|---|---|---|
| 201 / 200 | none (`state: "ready"`, `created`, `inviteUrl` when an owner invite was issued) | created / replay of an org that exists |
| 400 | `invalid_request`, `invalid_slug` | malformed |
| 401 | `unauthorized` | missing or wrong service token |
| 404 | `not_hosted` | `PLATFORM_ROOT_DOMAIN` unset, or SQLite |
| 409 | `slug_taken`, `slug_mismatch` | permanent, for an operator. `slug_mismatch`: the org exists under a different slug |
| 500 | `internal` | retried |

The console makes no deprovision or suspend call to any app today, so POS has none. Access ends through
the entitlement states below.

## Provisioning

Slugs follow the console's rule, `^[a-z][a-z0-9-]{1,30}$`. One transaction, run as the new org: the `organizations` row, the four default roles (`services/defaultRoles.ts`,
shared with the seeder), the `settings` row (store name = `organizationName`), and, when `ownerEmail` is sent, an
active administrator. Idempotent on `orgId`: a replay changes nothing about the org (a different slug is a 409)
and gives an owner only to an org with no users.

POS has no Steward ID sign-in yet, so the administrator gets a one-time set-password link, emailed to `ownerEmail`
after the transaction commits and returned as `inviteUrl`. The account is created with a random password nobody knows. The link is
`https://{slug}-stewardpos.app.<root>/accept-invite#token=<64 hex>`; the token is 32 random bytes, only its SHA-256 is stored
in `user_invites` (migration 068 Postgres, 066 SQLite), it expires after 72 hours and works once.
`POST /api/auth/invite/accept { token, password }` has no session: it finds the invite through the system path, requires the
request host to be that org's host, applies the password policy, and marks the invite used in the same transaction that
sets the password, so concurrent accepts cannot both succeed. It shares the sign-in rate limit. A failed mail does not fail the
call (still 201/200 with `inviteUrl`; the console shows the link). A replay before the invite is used replaces the token; once
the owner has set a password a replay issues nothing. `must_change_password` (migration 058 on Postgres, 056 on SQLite) stays for
passwords an operator resets, and provisioning no longer sets it. Hosted needs `EMAIL_ADAPTER=smtp` or `resend` for the mail to
arrive. `users.email` is unique per org (T-62c), so an owner address already used in another POS org is not a 409: that person gets an invite and accepts it by signing in with their existing password.

## Host check and tokens

With `PLATFORM_ROOT_DOMAIN` set: sign-in refuses a user whose org is not the one the host names, a session
token used on another org's host is refused, and a host that is not `{slug}-stewardpos.app.<root>` names no
org. All answer 401, so a caller learns nothing about which org an account is in. A register token with no
`orgId` claim is refused (it would otherwise fall into the default org). Set either `PLATFORM_ROOT_DOMAIN` or
`PLATFORM_CONSOLE_URL` and the claim is required.

## Entitlements

Checked on every credential that names an org: sessions, API keys, register tokens, display tokens (the
stream included, which closes on its next keepalive once the subscription is revoked) and pairing (checked before the code is spent). Keyed by product `pos`. ACTIVE and GRACE: full access. READ_ONLY: reads
and sign-out only, writes 403 (`SUBSCRIPTION_READ_ONLY`). REVOKED or never subscribed: 403. Signing out and refreshing a session are exempt from READ_ONLY. **A console outage fails open, following the last successful sync (T-58).** Only a network error, a timeout or a 5xx counts as an outage. A failed fetch of the console's signing keys counts too, whatever its status, as does a 200 with no keys in it; keys already held are still used where they can be. What happens in an outage depends on what the console last synced:

| Last synced state | Console unreachable |
|---|---|
| ACTIVE or GRACE with `expiresAt` | ACTIVE until `expiresAt`, then READ_ONLY. No added grace, no banner (the console's own deadline is already a grace: trial end, failed-payment grace, cancel at period end) |
| ACTIVE, no `expiresAt` | ACTIVE until last sync + 30 days (paid through, inferred), then `ENTITLEMENT_GRACE_DAYS` (default 14, whole days 0 to 365) still ACTIVE with the admin banner "We could not confirm your subscription; access continues until <date>" (`GET /api/auth/entitlement-notice`), then READ_ONLY |
| GRACE, no `expiresAt` | As synced |
| READ_ONLY, REVOKED | As synced. Never REVOKED by an outage |

After a failed or refused request the console is not asked again about that org for 30 seconds, so a console that hangs does not delay every request. A successful sync always wins: REVOKED or READ_ONLY from the console applies at once. A definite answer from the console (401, 403, 404, or a token that does not verify or names another org) is not an outage: no grace is applied, requests keep the last cached state as it was, jobs skip the org, and an error naming the status is logged. Jobs using `forEachOrg(..., { requires: 'active' })` follow the same rule (this replaces T-57's 15-minute cut-off). If the console has never been reachable for an org (nothing cached), requests are allowed rather than refused and jobs skip it, the same as steward-display. The cache is in memory, so a restart during an outage forgets the last sync. A church is never locked out of its till by a billing outage. Standalone installs are unchanged. Needs `PLATFORM_CONSOLE_URL` and `PLATFORM_SERVICE_TOKEN`. The token is verified with the configured
console URL as its issuer, and must name the org that was asked about.

### Open console item: paid_through

The console's entitlement response and JWT have no paid-through or current-period-end field. The token carries only `{ productKey, state, limits, expiresAt }` per product, and `expiresAt` is a hard deadline there (the console makes the entitlement READ_ONLY past it), not a paid-through date. The console sets it in three cases the token cannot tell apart: past_due (GRACE, failure plus 14 days, unpaid), a trial (unpaid), and cancel at period end (paid). POS therefore takes the safe rule: with an `expiresAt`, access ends there with no extra grace. A cancelling subscription, which has paid through its period end, gets no extra grace after it until the console sends a real `paid_through` (or a reason flag saying why `expiresAt` is set). For an ACTIVE entitlement with no `expiresAt` (a normal active subscription), paid through is inferred as the last sync plus 30 days, and the 14-day grace applies after that.

## Startup refuses

`PLATFORM_ROOT_DOMAIN` without `PLATFORM_CONSOLE_URL` and `PLATFORM_SERVICE_TOKEN`; a service token that is not
`stw_svc_pos_` plus at least 32 characters; a console URL that is not https (http only for localhost or
outside production); `PLATFORM_ROOT_DOMAIN` on SQLite.

## Not done here

POS is not yet sellable: `pos` is not in the console's `SELLABLE_PRODUCT_KEYS`
(`apps/console/src/lib/products.ts`). Adding it is the owner's go-ahead, and the console's
`docs/apps/stewardpos.md` still describes `027_rls.sql` (see T-51).

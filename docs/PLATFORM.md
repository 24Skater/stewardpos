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
| 201 / 200 | none (`state: "ready"`, `created`) | created / replay of an org that exists |
| 400 | `invalid_request`, `invalid_slug` | malformed |
| 401 | `unauthorized` | missing or wrong service token |
| 404 | `not_hosted` | `PLATFORM_ROOT_DOMAIN` unset, or SQLite |
| 409 | `slug_taken`, `owner_email_taken` | permanent, for an operator |
| 502 | `owner_email_undeliverable` | nothing was created; retried |
| 500 | `internal` | retried |

The console makes no deprovision or suspend call to any app today, so POS has none. Access ends through
the entitlement states below.

## Provisioning

One transaction, run as the new org: the `organizations` row, the four default roles (`services/defaultRoles.ts`,
shared with the seeder), the `settings` row (store name = `organizationName`), and, when `ownerEmail` is sent, an
active administrator. Idempotent on `orgId`: a replay changes nothing and sends nothing, and only gives an
owner to an org with no users.

POS has no Steward ID sign-in yet, so the administrator gets a random temporary password, emailed to
`ownerEmail` before the transaction commits. If the mail adapter cannot deliver (`EMAIL_ADAPTER=console`
counts as not delivered) the whole call rolls back with 502. A hosted deployment therefore needs
`EMAIL_ADAPTER=smtp` or `resend`. `users.email` is unique across orgs, so an owner address already used
in another POS org is a 409.

## Host check and tokens

With `PLATFORM_ROOT_DOMAIN` set: sign-in refuses a user whose org is not the one the host names, a session
token used on another org's host is refused, and a host that is not `{slug}-stewardpos.app.<root>` names no
org. All answer 401, so a caller learns nothing about which org an account is in. A register token with no
`orgId` claim is refused (it would otherwise fall into the default org). Set either `PLATFORM_ROOT_DOMAIN` or
`PLATFORM_CONSOLE_URL` and the claim is required.

## Entitlements

Checked per authenticated request, keyed by product `pos`. ACTIVE and GRACE: full access. READ_ONLY: reads
and sign-out only, writes 403 (`SUBSCRIPTION_READ_ONLY`). REVOKED or never subscribed: 403. A console
outage keeps the last answer for 24 hours, then clamps to READ_ONLY; with nothing cached the request is
allowed. Needs `PLATFORM_CONSOLE_URL` and `PLATFORM_SERVICE_TOKEN`.

## Not done here

POS is not yet sellable: `pos` is not in the console's `SELLABLE_PRODUCT_KEYS`
(`apps/console/src/lib/products.ts`). Adding it is the owner's go-ahead, and the console's
`docs/apps/stewardpos.md` still describes `027_rls.sql` (see T-51).

# Hosted provisioning

How a StewardPOS deployment serves many churches under the Steward platform. Running one shop on your
own server? Skip this page: leave every variable below unset and nothing changes.

## Turn it on

| Variable | Value |
|---|---|
| `PLATFORM_ROOT_DOMAIN` | The platform root, with no scheme. Shops are served at `{slug}-stewardpos.app.<root>`. Needs Postgres. |
| `PLATFORM_SERVICE_TOKEN` | This app's token, `stw_svc_pos_` plus a secret of at least 32 characters. The console holds the same value as `SERVICE_TOKEN_POS`. |
| `PLATFORM_CONSOLE_URL` | The console's base URL, for subscription checks. |
| `TRUST_PROXY` | The number of proxy hops in front of the app (1 behind the platform proxy). Required when hosted: at 0 the app refuses to start, because every tenant would share one rate-limit and gift-card lockout bucket keyed on the proxy's IP. |
| `EMAIL_ADAPTER` | `smtp` or `resend`. Provisioning emails the new administrator a temporary password. |

Restart the backend. `POST /api/internal/provision` now accepts the console's call and creates an
organization with its roles, settings and first administrator. The legacy `/api/webhooks/<provider>` URL answers 404 when hosted; each shop uses `/api/webhooks/<orgId>/<provider>`.

## What each shop sees

- Its administrator signs in at its own host with the emailed temporary password, is asked to choose a new one, and then sees only its own data.
- The same account on another shop's host is refused like a wrong password.
- A lapsed subscription (READ_ONLY) lets staff look but not change anything; a cancelled one stops
  access. The shop's data is kept.

## Checking it by hand

```sh
curl -X POST https://<backend>/api/internal/provision \
  -H "Authorization: Bearer $PLATFORM_SERVICE_TOKEN" -H 'Content-Type: application/json' \
  -d '{"orgId":"<uuid>","slug":"grace","organizationName":"Grace Church","ownerEmail":"pastor@example.org"}'
```

Repeating the call answers 200 and changes nothing. Details and status codes: `docs/PLATFORM.md`. How
isolation is enforced: `docs/guides/multi-tenant.md`.

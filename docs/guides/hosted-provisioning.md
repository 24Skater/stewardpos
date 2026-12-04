# Hosted provisioning

How a StewardPOS deployment serves many churches under the Steward platform. Running one shop on your
own server? Skip this page: leave every variable below unset and nothing changes.

## Turn it on

| Variable | Value |
|---|---|
| `PLATFORM_ROOT_DOMAIN` | The platform root, with no scheme. Shops are served at `{slug}-stewardpos.app.<root>`. Needs Postgres. |
| `PLATFORM_SERVICE_TOKEN` | This app's token, `stw_svc_pos_` plus a secret of at least 32 characters. The console holds the same value as `SERVICE_TOKEN_POS`. |
| `PLATFORM_CONSOLE_URL` | The console's base URL, for subscription checks. |
| `TRUST_PROXY` | The number of proxy hops in front of the app (1 behind the platform proxy). Required when hosted: at 0 the app refuses to start, because every tenant would share one rate-limit and gift-card lockout bucket keyed on the proxy's IP. Set it to exactly the real hop count: a higher value lets a client spoof its address through `X-Forwarded-For`. Only a whole number is accepted. The per-IP limits are login, pairing, gift-card lookup and the global limiter; the register, display, API-key and time-clock limiters key on the credential, which is already per tenant. |
| `ENTITLEMENT_GRACE_DAYS` | Optional, default 14, a whole number from 0 to 365 (anything else stops startup). When the console cannot be reached, how many days a normal active shop stays fully active after the inferred paid period (last check plus 30 days) ends. |
| `EMAIL_ADAPTER` | `smtp` or `resend`. Provisioning emails the new administrator a one-time set-password link, always through this platform transport (`EMAIL_FROM` is the fixed platform From). |
| `PLATFORM_EMAIL_DAILY_CAP` | Optional. Most platform-add-on emails one shop may send per UTC day (default 200). |
| `PLATFORM_SMS_DAILY_CAP` | Optional. The same for platform-add-on texts (default 100). |
| `PLATFORM_TWILIO_ACCOUNT_SID`, `PLATFORM_TWILIO_AUTH_TOKEN`, `PLATFORM_TWILIO_FROM` | Optional. The platform's Twilio account, used only for shops with the SMS add-on. |

A shop's own mail never uses the platform transport unless the shop has the add-on and chose it; see [email-sms.md](./email-sms.md#hosted-shops-platform-add-on-or-your-own-provider).

Restart the backend. `POST /api/internal/provision` now accepts the console's call and creates an
organization with its roles, settings and first administrator. The legacy `/api/webhooks/<provider>` URL answers 404 when hosted; each shop uses `/api/webhooks/<orgId>/<provider>`.

## What each shop sees

- Its administrator opens the emailed link (`https://{slug}-stewardpos.app.<root>/accept-invite#token=...`), chooses a password that meets the usual policy, signs in, and then sees only its own data. The link works once and expires after 72 hours. Only a hash of the token is stored, and no password, token or link is written to a log.
- The provisioning response also carries `inviteUrl`. When the mail cannot be sent the call still answers 201 (or 200 on a replay), so the console can show the link instead; copy it from there. Calling provisioning again before the link is used issues a new one and the old one stops working. After the owner has set a password a replay issues nothing.
- A replay also re-invites an owner whose account still has `must_change_password` set, whether from an operator password reset or from before invites existed. The link replaces that temporary password, so the old one stops working.
- An owner address that already has a sign-in (the person works in another shop) is not an error: it gets the same invite. On the accept page they enter their existing password instead of choosing one, which links this shop to their sign-in and changes nothing about the password. A wrong password does not link and counts against that sign-in's lockout. `inviteUrl` is still returned to the console; it can only link an identity its holder signs in to, never set a password. People an admin adds later (`POST /api/admin/users`) join the same way, by mailed invite only; the link is never returned to the admin.
- The same account on another shop's host is refused like a wrong password.
- A lapsed subscription (READ_ONLY) lets staff look but not change anything; a cancelled one stops
  access. The shop's data is kept.
- If the console cannot be reached (a network error, timeout or 5xx), a shop keeps working on its last known subscription. A normal active shop stays fully active for 30 days after the last successful check, then for `ENTITLEMENT_GRACE_DAYS` with a banner in the admin screens ("We could not confirm your subscription; access continues until <date>"), then read-only (never cut off) until the console is reachable again. A shop on a trial, a failed payment or a cancelling subscription stays active until the date the console gave, then read-only, with no extra grace. Billing and posting jobs follow the same rule. If the console answers with a definite no (401, 403, 404), no grace is applied. The console does not yet send a real paid-through date (see `docs/PLATFORM.md`).

## Checking it by hand

```sh
curl -X POST https://<backend>/api/internal/provision \
  -H "Authorization: Bearer $PLATFORM_SERVICE_TOKEN" -H 'Content-Type: application/json' \
  -d '{"orgId":"<uuid>","slug":"grace","organizationName":"Grace Church","ownerEmail":"pastor@example.org"}'
```

Repeating the call answers 200 and changes nothing. Details and status codes: `docs/PLATFORM.md`. How
isolation is enforced: `docs/guides/multi-tenant.md`.

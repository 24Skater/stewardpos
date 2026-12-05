# T-55 Tenant email and SMS when hosted: platform add-on or bring your own

Tier: sonnet. Review: Y (mail reputation, STANDARDS 11). Branch: feat/T-55-hosted-tenant-mail. Depends: T-52. Source: [V11-TENANCY.md](../V11-TENANCY.md) finding 18, owner decisions 6 and 7.

Owner decision: each hosted shop picks one, for email and for SMS separately.
- **Platform add-on (monthly fee):** we send through the platform transport. The console's entitlement for the org carries add-on flags (`addons: ['email', 'sms']`), read the same way as the subscription state (T-52). Billing stays in the console. Platform email uses a fixed platform From, the org's name as display name and the org's Reply-To. A daily cap per org (`PLATFORM_EMAIL_DAILY_CAP`, `PLATFORM_SMS_DAILY_CAP`) protects sending reputation; over the cap the send is `failed` with a clear message.
- **Bring your own provider:** the org enters its own credentials (email: SMTP, SendGrid, Mailgun or Postmark API key; SMS: its own Twilio account), encrypted with `encryptCredentials`. Settings tests the connection before saving.
- **Neither:** the send is "unavailable", never routed through the platform account.

## Files
- `backend/src/services/email.ts` and `sms.ts`: `resolveTarget` takes `purpose: 'tenant' | 'platform'`, and sends default to `tenant`. A hosted `tenant` send uses the org's own provider if set, else the platform transport only with the add-on, else unavailable. Only provisioning (T-52 `orgProvisioning.ts`) and the password flows pass `platform`.
- Email providers beyond SMTP: add API transports for SendGrid, Mailgun and Postmark behind the existing email port (check for existing ones first; use plain HTTPS calls, no new SDK unless one is already installed).
- Settings > Email and Settings > SMS show the three choices, the add-on state from the console ("Included in your plan" or "Add it in your account"), and a "Send test" button.
- When nothing is set up, the invoice, quote, PO and receipt send actions show "Email is not set up for this organization" rather than a fake success (the T-08 rule).

## Tests
- Hosted, no provider, no add-on: an invoice send returns `failed` with that message, and no transport is called.
- Hosted with the add-on: the platform transport sends with the org's display name and Reply-To; the daily cap refuses the next send.
- Hosted with its own SendGrid key: the org's provider is used, never the platform one.
- Hosted provisioning mail still goes out through the platform transport.
- Standalone is unchanged, and the environment fallback still works.

## Docs
`docs/guides/email-sms.md` (setup per provider), `docs/guides/hosted-provisioning.md`. CHANGELOG line.

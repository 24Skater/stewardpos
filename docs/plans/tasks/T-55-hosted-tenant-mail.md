# T-55 Tenant mail when hosted: own provider or none

Tier: sonnet. Review: Y (mail reputation, STANDARDS 11). Branch: feat/T-55-hosted-tenant-mail. Depends: T-52. Source: [V11-TENANCY.md](../V11-TENANCY.md) finding 18.

Needs an owner decision before it starts.
- **Proposed default:** when hosted, the environment mail transport carries platform mail only (provisioning, password reset). Tenant mail needs the org's own provider; without one the send is "unavailable", never routed through the platform account.
- **Alternative:** tenant mail goes through the platform transport with a fixed platform From, the org's name as display name, the org's Reply-To, and a daily cap per org.

## Files
- `backend/src/services/email.ts`: `resolveTarget` takes `purpose: 'tenant' | 'platform'`, and `sendEmail` defaults to `tenant`. Under the proposed default, a hosted `tenant` send never falls back to the environment. Only provisioning (T-52 `orgProvisioning.ts`) and the password flows pass `platform`.
- When hosted with no provider configured, Settings > Email says "Email is not set up for this organization". The invoice, quote, PO and receipt send actions show the same message rather than a fake success (the T-08 rule).

## Tests
- Hosted with no org provider: an invoice send returns `failed` with that message, and the environment transport is never called.
- Hosted provisioning mail still goes out through the environment transport.
- Standalone is unchanged, and the environment fallback still works.

## Docs
`docs/guides/email-sms.md`, `docs/guides/hosted-provisioning.md`. CHANGELOG line.

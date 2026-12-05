# T-54 Hosted-mode guards: proxy trust and legacy webhook path

Tier: sonnet. Review: Y (rate limits, webhooks). Branch: fix/T-54-hosted-guards. Depends: T-51, T-52. Source: [V11-TENANCY.md](../V11-TENANCY.md) findings 16 and 17.

## Files
- `backend/src/config/index.ts`, next to the T-52 startup checks: when `PLATFORM_ROOT_DOMAIN` is set, refuse to start with `TRUST_PROXY=0`. The error names the variable and the reason: otherwise every tenant shares one rate-limit and gift-card lockout bucket, keyed on the proxy's IP. Standalone is unchanged.
- `backend/src/api/routes/webhooks.ts`: when hosted, `/api/webhooks/:provider` (the default-org path) answers 404, the same answer as an unknown org. Standalone keeps the path.
- `docs/guides/hosted-provisioning.md` and `env.example`: `TRUST_PROXY` is required when hosted, set to the number of proxy hops in front of the app.

## Tests
- Config: hosted with `TRUST_PROXY=0` refuses to start; hosted with 1 starts; standalone with 0 starts.
- Webhooks: when hosted, the legacy path returns 404 and the per-org path still verifies. When standalone, the legacy path still works.

## Docs
CHANGELOG line.

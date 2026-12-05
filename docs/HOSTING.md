# Hosting invariants

Two rules this repository holds itself to, both enforced by
`scripts/ci/check-platform-boundaries.sh` as the **Platform boundaries** CI job.

Neither requires anything hosted. StewardPOS runs standalone, and today that is
the only way it runs.

That guard sits alongside, not inside, the gitleaks **Secret scan** job:
gitleaks finds secrets by shape, and a hosted-billing Stripe key and a store's
own Stripe key have exactly the same shape. What this guard enforces is the
variable name.

## 1. No hardcoded production domain

A deployment domain is configuration, never a source constant. In this
repository that means `deploy/edge/sites/*.caddy` and the comma-separated
`CORS_ORIGIN` list — not a literal hostname compiled into the app.

## 2. No hosted-billing credentials

If this app is ever run as part of a hosted subscription, the billing for that
subscription is not this app's business. Credentials named `STRIPE_PLATFORM_*`
must never appear here, and this app never imports a billing client belonging to
whoever hosts it.

That is entirely separate from the Stripe and Square integrations POS uses for a
store's *own* money, which are ordinary application configuration and belong in
the encrypted settings row where they already live.

## How tenancy is enforced

On Postgres, one database can serve many organizations, and Postgres enforces
the isolation with row-level security rather than a query-layer guard. There is
no ORM to hook: raw SQL across two adapters, with inserts that never name
`org_id`. RLS makes those queries correct without rewriting them, including the
ones nobody has written yet.

- Every tenant table has `org_id NOT NULL`, defaulting to the request's org, and
  `ENABLE` plus `FORCE ROW LEVEL SECURITY` with one `tenant_isolation` policy
  (migrations 056 and 057). `FORCE` binds a table owner too, unless it is a
  superuser or has `BYPASSRLS`.
- The org is set **transaction-locally** (`set_config(..., true)`) by a wrapper
  around the app's pool, so it cannot leak to the next request on a pooled
  connection. A statement with no org fails rather than guessing one.
- The server connects as an app role that is not a superuser, does not bypass
  RLS and owns nothing. Pre-org lookups (login, API keys, pairing) use a separate
  `BYPASSRLS` system role through a handful of named functions.
- The server refuses to start if the app role is privileged or if any tenant
  table is missing RLS, `FORCE` or the policy, and names the tables.

Details, roles and known limits: `docs/guides/multi-tenant.md`. Provisioning a
second organization from the console is not built yet (T-52).

**SQLite is single-organization, development and test only, permanently.** It
has neither `ALTER COLUMN` nor row-level security.

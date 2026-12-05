# StewardPOS multi-tenancy (platform Phase 3): Postgres row-level security

Inputs: [docs/HOSTING.md](../HOSTING.md) ("Not yet: multi-tenancy"), [docs/guides/multi-tenant.md](../guides/multi-tenant.md), [STANDARDS.md](./STANDARDS.md), and the platform decision record linked from `steward-platform/docs/apps/stewardpos.md`. This file holds the plan and every task spec; executors read their task section here instead of a file in `tasks/`.

Goal: one Postgres database serves many churches, and Postgres itself, not application code, stops one org from reading or writing another org's rows. When this file is done, POS can be provisioned by the console and added to `SELLABLE_PRODUCT_KEYS` in steward-platform.

## Owner decisions (2026-11-30)

1. **Sequencing:** T-32 (customer display) lands first. v1.1 is then frozen while T-47 to T-50 land, because they touch both adapters, CI and every compose file. v1.1 Phases 10-13 resume after T-50. T-51 and T-52 may run alongside v1.1.
2. **Org context:** an `AsyncLocalStorage` holding the request's org, plus a pool wrapper that runs every statement inside a transaction that first sets `app.org_id`. This reverses the guide's "no async-local store" rule. That rule was written to stop a background job from *silently* reading the wrong tenant. Under `FORCE` RLS, with `org_id` defaults that read the setting, a missing org fails loudly instead: the wrapper throws, reads return nothing and inserts error. T-48 updates the guide.
3. **Webhooks:** each org gets its own URL, `/api/webhooks/:orgId/:provider`. The org is known before the signature check, so each org keeps its own signing secret.

## What exists (verified 2026-11-30 against migrations 001-052)

- 73 tables. 53 have `org_id`. 18 tenant tables do not: `user_roles`, `api_keys`, `refund_transactions`, `receipt_emails`, `employee_discounts`, `discount_usage`, `loyalty_programs`, `customer_loyalty`, `loyalty_transactions`, `archived_customers`, `archived_quotes`, `archived_orders`, `terminal_transactions`, `register_credentials`, `register_shifts`, `register_overrides`, `tax_class_rates`, `webhook_events`. `organizations` and `schema_migrations` are the only global tables.
- `payment_attempts.org_id` is nullable with no default. `locations` and `registers` are `NOT NULL` with no default.
- `settings` is a singleton (`PRIMARY KEY id`, `CHECK (id = 1)`), and almost everything reads it.
- These global UNIQUEs need to become per org: `roles.name`, `categories.name`, `discount_types.code`, `promo_codes.code`, `returns.return_number`, `store_credits.code`, `gift_cards.code_hash`. `users.email` stays global (see T-49).
- The app, migrator, seeder, CI and all four Postgres compose files connect as the database superuser, and a superuser bypasses RLS. `admin.ts` (demo reset) and `setup.ts` reach into the adapter's private pool with `(adapter as any).pool`.
- Landed after this inventory, before T-47: 053 `customer_displays` and 054 `display_states` (T-32, #141/#145; both carry `org_id`), and 055 inbound-order columns on `orders` (T-33, #146). The T-33 Postgres insert names `org_id` as `COALESCE($n::uuid, <default org>)`; T-49 must drop that fallback along with the fixed defaults. T-49 re-inventories against the latest migration rather than trusting the counts here.
- The adapter has 250 standalone `this.pool.query` calls and 18 `pool.connect()` transactions. Each transaction runs `BEGIN` first. No savepoints, `LISTEN`, advisory locks, cursors or `COPY` are used.
- Paths that run before an org is known: password login, the JWT user load, `X-API-Key` lookup, register pairing and register tokens, display pairing and tokens (T-32), the Stripe and Twilio webhooks, the setup wizard's admin count, five interval jobs (webhook delivery, gift-card expiry, loyalty expiry, invoice overdue, time-clock stale), the seeder, the migrator, and `scripts/encrypt-credentials.ts`.

## Order

T-32 (v1.1) -> T-47 -> T-48 -> T-49 -> T-50 -> {T-51, T-52}

Each task is one PR, ships alone, and leaves `main` green. T-47 and T-48 change no behaviour on a single-org install, T-49 changes only defaults and keys, and T-50 is the switch.

| ID | Title | Tier | Diff | Depends on | Opus review |
|---|---|---|---|---|---|
| T-47 | Owner, app and system roles | sonnet | L | T-32 | Y |
| T-48 | Org context: AsyncLocalStorage, pool wrapper, system path | opus | L | T-47 | Y |
| T-49 | Schema: org_id everywhere, defaults from context, per-org keys and settings | sonnet | L | T-48 | Y |
| T-50 | Enable and force RLS, isolation tests, startup guard | opus | M | T-49 | Y |
| T-51 | Per-org webhooks, upload prefixes, per-org jobs, docs | sonnet | M | T-50 | Y |
| T-52 | Provisioning endpoint, host check, sell POS | sonnet | M | T-50 | Y |

Migration numbers are taken at merge time (STANDARDS 6). These are Postgres-only: SQLite stays single-org (see "SQLite" below).

---

## T-47 Owner, app and system roles

Branch: `feat/T-47-db-roles` (PR #147). No RLS yet, and no behaviour change. As built: the setup wizard's custom-database option was removed (owner decision), the running server holds no owner credentials, and a startup self-check refuses a superuser, BYPASSRLS or owning `DB_USER`.

- Three roles:
  - **Owner:** the existing superuser or owner from the compose files. It runs migrations, the seeder bootstrap, the demo-reset `TRUNCATE`, backup and restore.
  - **`app`:** `LOGIN NOSUPERUSER NOBYPASSRLS`, owns nothing, and gets `SELECT, INSERT, UPDATE, DELETE` on all tables, `USAGE` on sequences, and the matching `ALTER DEFAULT PRIVILEGES`.
  - **`system`:** like `app`, but `BYPASSRLS`. Only T-48's narrow system path uses it.
- Role creation lives in the migrator as code, not in a SQL file, because passwords come from env: `DB_APP_PASSWORD` and `DB_SYSTEM_PASSWORD`. It is idempotent (`CREATE ROLE` if missing, `ALTER ROLE ... PASSWORD` otherwise), and the grants are re-run on every migrate so new tables are covered.
- Config:
  - `DB_USER`/`DB_PASSWORD` become the app role.
  - New `DB_OWNER_USER`/`DB_OWNER_PASSWORD` for the migrator, the seeder and the scripts.
  - New `DB_SYSTEM_USER`/`DB_SYSTEM_PASSWORD`.
  - Zod-validated in `config/index.ts`.
  - Postgres mode refuses to start if the owner and app users are the same, with a message that names the variables. No silent fallback.
- Update every place the database user is configured:
  - `docker-compose.yml`, `.prod.yml`, `.demo.yml` and `.tenant.yml`.
  - `backend/docker-entrypoint.sh`, where migrate runs as the owner.
  - `scripts/backup.sh`, `restore.sh` and `tenant.sh`.
  - `backend/env.example` and the root `.env.example`.
  - `.github/workflows/ci.yml`: migrate as `postgres`, then run tests as the app role.
  - The integration `harness.ts`: the adapter uses the app role, and raw arrange SQL uses an owner pool.
- Move the raw SQL in `admin.ts` (demo reset) and `setup.ts` behind owner-pool functions in `services/`. `setup.ts` `/complete` receives owner credentials from the wizard and creates the app and system roles through the same migrator code.
- Tests:
  - The migrator creates the roles idempotently. Running it twice works.
  - The app role cannot `CREATE TABLE`, `TRUNCATE` or `ALTER`.
  - The full integration suite passes as the app role.
- Docs: `docs/guides/install-vps.md`, `upgrade.md` (existing installs: set the new variables, then run migrate once) and `deploy-alternatives.md`. Add a CHANGELOG line.

## T-48 Org context: AsyncLocalStorage, pool wrapper, system path

Branch: `feat/T-48-org-context`. There are still no policies, so behaviour on one org is unchanged, but every database statement now carries an org.

- `backend/src/services/orgContext.ts`:
  - `runWithOrg(orgId, fn)`, `currentOrgId()` (throws `OrgContextMissingError` when none is set) and `runAsSystem(fn)`.
  - `orgId` is validated against a strict UUID regex before it is ever used.
- Pool wrapper inside `PostgresAdapter` (the 250 call sites stay as they are):
  - **`this.pool.query`:** check out a client, then send `BEGIN; SELECT set_config('app.org_id', '<validated uuid>', true)` as one round trip. Run the statement, then `COMMIT`. On any error, `ROLLBACK` and `release(err)` so a broken connection is destroyed rather than returned to the pool.
  - **`this.pool.connect()`:** returns a client whose `query('BEGIN')` also sets the org.
  - **No org:** throw. Never fall back to `DEFAULT_ORG_ID` inside the wrapper.
  - **Setting scope:** `set_config(..., true)` is transaction-local. That is what makes the pooled-connection leak impossible, and T-50 proves it.
- Request wiring:
  - `authenticate` resolves the org, then runs the rest of the chain inside `runWithOrg(req.orgId, next)`.
  - For a JWT, the org comes from `claims.orgId` before the user load. Only legacy tokens without the claim use the system lookup.
  - `optionalAuth`, `registerContext`, `requireRegisterToken` and the display-token middleware do the same.
- System path: a separate small pool as the `system` role, with only these named functions and no generic query:
  - `findLoginUser(email) -> { id, orgId }`
  - `findApiKeyByPrefix`
  - `findRegisterCredentialByPrefix` (pairing and token)
  - `findDisplayCredentialByPrefix`
  - `listOrgIds`
  - `claimDueDeliveries`
  - `countAdmins` (setup guard)

  Each lookup returns the org, and everything after it runs in `runWithOrg`. Grep-checked by a test: nothing outside `services/systemDb.ts` uses the system pool.
- Jobs:
  - The four sweeps loop over `listOrgIds()` and run each org in `runWithOrg`.
  - Webhook delivery claims through the system path, then handles each row in that row's org.
  - The seeder and scripts use `runWithOrg(DEFAULT_ORG_ID)` (bootstrap) or loop over the orgs (`encrypt-credentials`).
  - The fire-and-forget `updateApiKeyLastUsed` runs inside the request's context.
- SQLite: the wrapper does not exist there. `orgContext` is shared, so routes behave the same.
- Tests:
  - The wrapper sends `set_config` with the org, commits and rolls back correctly, throws without an org, and rejects a non-UUID.
  - Integration: a request handler reads `current_setting('app.org_id', true)` and sees its own org.
  - After the request finishes, the same pooled connection reports no setting.
  - Every job sets context.
- Docs: rewrite the "do not reach for an async-local store" paragraph in `docs/guides/multi-tenant.md` with the reason it changed.

## T-49 Schema: org_id everywhere, defaults from context, per-org keys and settings

Branch: `feat/T-49-tenant-schema`. Postgres migration only.

- **Add `org_id` to the 18 tables.** Backfill from the parent row: for example, `register_credentials` from `registers` and `refund_transactions` from `returns`. Use the default org where there is no parent. Then make the column `NOT NULL`. Fix `payment_attempts` (backfill, `NOT NULL`).
- **Defaults from context.** On every tenant table, set `org_id DEFAULT current_setting('app.org_id')::uuid`, with no `missing_ok`, so an insert without context errors. This is what scopes the inserts that never name `org_id`, with no adapter change. It replaces the fixed-UUID default from migration 026. Update `orgIdWriteCoverage.test.ts` and STANDARDS rule 5 to say new tables use the context default.
- **Per-org UNIQUEs.** The seven keys listed under "What exists" become `UNIQUE (org_id, x)`.
  - `users.email` stays globally unique for now. Login is by email alone and the platform's SSO identity is global. The cost: a signup that collides with another org's address is refused, which reveals that the address exists. Record that in the guide.
  - Update every `ON CONFLICT` target that names a changed key.
- **Per-org settings.** Drop `CHECK (id = 1)`, add `UNIQUE (org_id)`, and keep `id` as a surrogate key. `getSettings`/`updateSettings` select by `org_id = current_setting('app.org_id')::uuid` and upsert `ON CONFLICT (org_id)`. Remove the singleton assumption from `SINGLETON_ENTITY_ID`.
- **Global-table check.** `webhook_events` gains `org_id`. Its primary key becomes `(org_id, id)`, because the same Stripe event id could reach two orgs on different accounts.
- **Remove the default-org fallbacks left by T-48** (marked `// shortcut:` in code): `systemDb.ts` `orgOf` and `auth.ts` `user.orgId ?? DEFAULT_ORG_ID` throw on a missing org once every `org_id` is `NOT NULL`. `api_keys` gets `org_id` here, so keys stop resolving to the default org.
- Not in scope: composite foreign keys from child to parent org. Foreign key checks bypass RLS, so a row could point at another org's UUID, but UUIDs are not guessable and the policy's `WITH CHECK` still pins the row's own org. Recorded as a known limit in the guide. Add them later if a real path to a foreign id appears.
- Tests:
  - The migration runs on a database seeded with data from migration 052, and every backfill is correct.
  - An insert without context fails.
  - The per-org uniques let two orgs share a code, and still block a duplicate within one org.
  - Two orgs each have their own settings row.

## T-50 Enable and force RLS, isolation tests, startup guard

Branch: `feat/T-50-rls`. This is the switch.

- Migration: on every table with `org_id`, run `ENABLE` and `FORCE ROW LEVEL SECURITY` and create one policy, `tenant_isolation`, with `USING (org_id = current_setting('app.org_id', true)::uuid) WITH CHECK (same)`. Loop over `information_schema` rather than a hand list, the way 014 did.
- Startup guard (Postgres mode): refuse to start if the app role is a superuser, has `BYPASSRLS`, or owns any table. Print the role and the reason.
- Tests (the point of the task):
  - **Pooled-connection leak test:** pool `max: 1`. Run org A's request, then org B's request, on the same connection. B sees none of A's rows, and `current_setting('app.org_id', true)` is empty between them. This is the test the decision record names.
  - **Two-org suite:** two orgs with overlapping data in products, orders, customers, settings, gift cards (same code), users, API keys, registers, invoices and payment attempts. Assert on absence as well as presence, and on cross-org `UPDATE`/`DELETE` affecting zero rows.
  - **Catalogue test:** read `pg_class` and `pg_policies`. Every table with `org_id` must have RLS enabled, forced and with the policy. Every public table without `org_id` must be on an explicit allowlist (`organizations`, `schema_migrations`). A future table that forgets either fails the build.
  - **Index check (added from the T-49 review):** every table with `org_id` has an index whose first column is `org_id`; add the missing ones in the T-50 migration (from migrations 030-054: outbox, webhook, message log, tax, modifier, quick key, variant option, gift card ledger, invoice/PO line, time break/edit, display tables).
  - **System path:** `findLoginUser` finds a user in either org. The app role cannot see across orgs even with `app.org_id` unset.
- Docs: `docs/guides/multi-tenant.md` and the "Not yet: multi-tenancy" section of `docs/HOSTING.md` become "how tenancy is enforced", not "what is missing". Add a CHANGELOG line.

## T-51 Per-org webhooks, upload prefixes, per-org jobs, docs

Branch: `feat/T-51-tenant-edges`.

- Webhooks:
  - New path `/api/webhooks/:orgId/:provider`. The route validates the UUID, finds the org through the system path (404 if unknown), and runs verify and handle inside `runWithOrg`.
  - The old path `/api/webhooks/:provider` maps to the default org, so a single-shop install keeps working.
  - The Twilio signature URL is rebuilt from the per-org path (`twilioHandler.ts`).
  - The Settings screens show each org's own webhook URL.
- Uploads: new keys get an `<orgId>/` prefix. Existing default-org files stay where they are, because reads resolve the stored key. Uploading requires authentication, which it already does; confirm it and add a test.
- Per-org settings in jobs: the loyalty cutoff, the invoice-overdue "today" (store timezone) and the time-clock limits read each org's own settings inside the loop from T-48.
- Platform docs: in steward-platform, update `docs/apps/stewardpos.md` ("027_rls.sql" is stale) as a separate small PR there.

## T-52 Provisioning endpoint, host check, sell POS

Branch: `feat/T-52-provisioning`. Copy the Display/Table pattern. The vendored `platform-client`, `PLATFORM_CONSOLE_URL` and `PLATFORM_SERVICE_TOKEN` are the reference; read `steward-display` first.

- A service-token-authenticated provisioning endpoint. It creates the org, its first admin, default roles and the settings row in one transaction, through the seeder logic made callable per org. It is idempotent on the console's org id.
- Host check: when `PLATFORM_ROOT_DOMAIN` is set, resolve `{tenant}-pos.<app domain>` to an org, the way `steward-table/lib/platform-domain.ts` derives hosts. After login, refuse a user whose org does not match the host.
- A register-principal token without an `orgId` claim still maps to the default org (`auth.ts`, left from T-48/T-49): require the claim before POS is provisioned for a second church.
- Entitlement check against the console, the same way the other apps do it.
- Then a steward-platform PR adds `pos` to `SELLABLE_PRODUCT_KEYS`. That PR is the "sell POS" moment, and it needs the owner's go-ahead.

---

## SQLite

SQLite has no RLS and stays single-org, as `docs/HOSTING.md` already says. In SQLite mode, startup refuses a second row in `organizations`. Everything else behaves as it does today.

## Risks

- **Per-statement transactions** add two round trips to each standalone query. The connection is on the same host or LAN, so expect well under 1 ms each. Measure checkout latency before and after T-48, and batch the hot read paths only if the numbers say so.
- **A path missed by T-48** fails loudly (it throws) instead of leaking. Such paths show up as errors in tests and logs, which is the intended failure mode.
- **`users.email` global** reveals that an address exists across orgs (T-49). Accepted until login is org-scoped.
- **Foreign key checks bypass RLS** (T-49). Accepted; see above. T-50 adds scoped pre-reads where a client supplies a foreign id (invoices first); composite `(org_id, id)` foreign keys remain the upgrade path.

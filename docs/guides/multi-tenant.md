# Multi-tenancy: how tenant isolation is enforced

On Postgres, one database can serve many organizations, and **Postgres itself**,
not application code, stops one organization from reading or writing another's
rows. SQLite is a single organization (see the end of this page).

## The pieces

**An `organizations` table.** Every install has the default organization:

```
id    00000000-0000-0000-0000-000000000001
name  Default Organization
slug  default
```

**`org_id` on every tenant table** (migration 056): `NOT NULL`, with
`SET DEFAULT current_setting('app.org_id')::uuid` and no `missing_ok`. Inserts never name
`org_id`; they land in the request's org, and an insert made with no org
context raises an error instead of being filed under a guessed org.

**Row-level security, enabled and forced** (migration 057). Every table with
`org_id` has one policy:

```sql
CREATE POLICY tenant_isolation ON <table> FOR ALL
  USING      (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
```

`USING` hides other orgs' rows from `SELECT`, `UPDATE` and `DELETE` (an update or
delete aimed at another org's row affects zero rows). `WITH CHECK` rejects an
insert or update that would write a row into another org, even one that names
`org_id` explicitly. `NULLIF` makes "never set" and "set earlier on this pooled
connection, now empty" mean the same thing: no org, so no rows.

`FORCE` makes the policy bind the table owner as well. A superuser and a role
with `BYPASSRLS` are never bound; the app role is neither and owns nothing, and
the startup check refuses to run if that changes.

`organizations` has no `org_id`; its key is the org. It carries the same policy
on `id`, so the app role sees only its own organization's row: the others hold
every other tenant's name, slug and register policy, and nothing in a request
needs them. Listing organizations (the jobs) goes through the system role.

Every table with `org_id` has an index whose first column is `org_id`, because
every policy check filters on it.

## How a statement gets its org

**Requests.** `authenticate` (and the register and display token middleware)
resolves the org, from the JWT's `orgId` claim or the credential's row, and runs
the rest of the request inside `runWithOrg` (`services/orgContext.ts`, an
async-local store).

**The pool wrapper.** Every Postgres statement the adapter sends runs in a
transaction that first runs `set_config('app.org_id', <org>, true)`. The `true`
makes the setting transaction-local, so it ends with the transaction and cannot
leak to the next borrower of a pooled connection; a test borrows one connection
for org A and then org B and checks exactly that. A statement with no org in the
store throws `OrgContextMissingError` before it reaches a connection. There is no
fallback to the default org.

This reverses an older rule in this guide against an async-local store. That
rule existed because a background job has no request and could *silently* read
the wrong tenant. Under forced RLS a missing org fails loudly instead: the
wrapper throws, reads return nothing and inserts error.

**Jobs** loop over `listOrgIds()` and run each org inside `runWithOrg`.

**The system path.** Lookups that happen before an org is known (password login,
API keys, register and display pairing and tokens, the webhook delivery claim,
the setup wizard's admin count, the org list) are named functions in
`services/systemDb.ts`, on a separate pool as the `system` role, which has
`BYPASSRLS`. There is no generic query there, each lookup returns the org, and
everything after it runs in `runWithOrg`. Nothing else may use that pool; a test
checks it.

## Roles

| Role | Bound by RLS | Used by |
|---|---|---|
| owner (`DB_OWNER_USER`) | No (superuser or `BYPASSRLS`) | migrator, seeder, demo reset, backup |
| app (`DB_USER`) | Yes | the running server |
| system (`DB_SYSTEM_USER`) | No (`BYPASSRLS`) | `services/systemDb.ts` only |

`FORCE` never binds the owner in practice: the Compose files create it as the
Postgres image's superuser, and on any database the migrator's owner needs
superuser or `BYPASSRLS` to create the `BYPASSRLS` system role. So migrations and
the demo reset (`TRUNCATE`, and its `DELETE` of users) see every org. What
`FORCE` guards against is any other role that comes to own a table. The seeder
still runs in `runWithOrg(DEFAULT_ORG_ID)` through the pool wrapper, because the
`org_id` defaults need an org.

## The startup guard

Before the port opens, `services/dbSelfCheck.ts` refuses to start if `DB_USER`
is a superuser, bypasses RLS, belongs to another role or owns anything, **or if
any tenant table (every table with `org_id`, plus `organizations`) lacks
`ENABLE`, `FORCE` or the `tenant_isolation` policy, or carries any other policy,
or a policy expression other than the one above, or if any other public table has
a policy at all**. Permissive policies OR together, so a second one would open
every org. The error names the tables. A half-migrated or hand-edited database
cannot serve requests.

**Client-supplied foreign ids.** Foreign key checks bypass RLS, so an insert that
takes an id from the request reads it through RLS first (404 if not visible):
the invoice's customer, a purchase order's vendor and products, and the customer
on a loyalty points change.

## Webhooks, uploads and jobs

- **Inbound webhooks** use `/api/webhooks/:orgId/:provider`. The route confirms the org exists through
  `systemDb.orgExists`, then verifies the signature and handles the event inside `runWithOrg(orgId)`, so it
  uses that org's own settings and secret. See [webhooks](./webhooks.md).
- **Uploads** are stored under `<orgId>/<kind>/<file>`, and the saved URL is `/uploads/<orgId>/<kind>/<file>`.
  Files stored before orgs existed keep their `/uploads/<kind>/<file>` key and keep working, because a read
  uses the key as stored. Uploading and deleting need a signed-in user with the permission for that kind. Reads
  of `/uploads` are public (no sign-in) and rely on the unguessable file name; they are not org-checked.
  Multer reads the body after the request context is set, so the upload handler re-enters the user's org
  before it touches storage or the database.
- **Jobs** run once per org through `forEachOrg`, and each sweep reads that org's own settings: the loyalty
  expiry cutoff, the invoice "today" in the org's time zone, and the time clock's maximum shift.

## Adding a table

New tables follow STANDARDS rule 5: `org_id UUID NOT NULL REFERENCES
organizations(id) DEFAULT current_setting('app.org_id')::uuid`. Then enable and
force RLS, add the `tenant_isolation` policy and an `org_id`-leading index in the
same migration (copy the loop in 057, or the statements for one table). Adding
`org_id` to an existing table goes in this order: backfill, `SET DEFAULT`, then
`SET NOT NULL` (no insert names `org_id`, so the constraint without the default
rejects every write; see migrations 026 and 056). The
catalogue test (`rls.integration.test.ts`) fails the build if a table with
`org_id` lacks any of these, or if a table without `org_id` is not on its
explicit allowlist (`organizations`, `schema_migrations`), and the startup guard
refuses to run against it.

## Known limits

**`users.email` is per org, the sign-in identity is global.** One person may hold a user row in
several orgs (migration 072): `users.email` is unique per org, case-insensitively, on
`(org_id, lower(email))`, and every `ON CONFLICT` insert names that index. Sign-in is by the
identity (`identities`, unique by email, reachable only through `systemDb.ts`), and a user row
is linked to it only when its holder proves the identity: an org admin cannot link an address
by typing it. Every other natural key is per org (migration 056): `roles.name`,
`categories.name`, `discount_types.code`, `promo_codes.code`, `returns.return_number`,
`store_credits.code` and `gift_cards.code_hash`.

Adding a person on a hosted org is by invite only (`POST /api/admin/users` creates an unlinked
row and mails a one-time link; the admin sets no password and never sees the link). The answer
is the same whether or not the address already has an identity, so an org learns nothing about
other orgs. On accept, a new address chooses a password; an address that already has an identity
signs in with its existing password (checked against the identity's lockout, never replaced), and
only then is the row linked. `POST /api/admin/users/:id/invite` sends a pending, active row a fresh
invite (hosted only; it replaces the earlier unused one) and answers `inviteSent`; the web Users screen offers it as **Resend invite**. A provisioning `ownerEmail` that already has an identity gets the
same invite instead of a 409. A session token minted before tokens named their org, for an address
held in several orgs, names none of them and is refused.

**Switching orgs (T-62d, migration 073).** A person in two or more hosted orgs gets an org switcher
in the admin sidebar. `GET /api/auth/orgs` lists only the caller's own active memberships (the system
path, keyed by the session's identity). `POST /api/auth/switch { orgId }` checks the identity has an
active, non-till-only row in that org and that the org is entitled, stores a hand-off row there (RLS,
`session_handoffs`: SHA-256 of the code only, 60 seconds, one `users` row and identity) and returns
`https://{slug}-stewardpos.app.<root>/handoff#token=...`. The code rides in the fragment, never a
query string. The page posts it to `POST /api/auth/handoff` on that host; the route finds the row
by hash on the system path, runs the unchanged host check, spends it with one conditional `UPDATE`,
re-checks the row is still active and linked to the same identity, and mints a normal session at
the identity's current session version. The session on the first host is untouched. Any refusal
(not a member, till-only, inactive, unentitled, used, expired, wrong host) is the same plain answer,
and a refused host check does not spend the code. A till session cannot switch. Standalone: the
three routes answer 404 and the switcher is hidden. Audit: the hand-off sign-in is recorded in the
target org only, naming neither org; the operator log has identity, from and to org, outcome.
Removing a membership drops the org from the list and refuses its sessions and any unspent code.
**Portfolio (T-63).** `GET /api/portfolio` (page: `/admin/portfolio`, "My Organizations") lists every org the
signed-in identity is an active linked member of, from `listMembershipsForIdentity` (the only cross-org
query). Each org is then read alone, four at a time with a 3-second limit, inside `runWithOrg` under that
org's RLS: the person's own `users` row there is re-read (active, same identity, not till-only) and the
figures are returned only if that row's role holds `reports: read`; otherwise the card has `figures: null`.
An org that is REVOKED or never subscribed shows its state and no figures. The figures are a fixed five:
today's net sales and order count (UTC day, as the dashboard), open invoices count and balance (the AR
aging set) and active memberships. An org that errors or times out is left out, not guessed at. Nothing
is cached, so a removal or role change shows on the next request. Standalone shows one card for the
current org. A till session is refused. The operator log records the identity and the count of orgs only.

**Composite foreign keys.** A child's foreign key to its parent does not include
`org_id`, and foreign key checks bypass RLS, so a row could point at another
org's UUID. UUIDs are not guessable, and `WITH CHECK` still pins the row's own
org. Add composite keys if a real path to a foreign id appears.

**Still to do.** Per-org webhook URLs, upload key prefixes and per-org settings
in jobs (T-51). The console creates organizations through the provisioning
endpoint, and the host names the org: see `docs/guides/hosted-provisioning.md`.

## Testing a change to any of this

The thing worth testing is not that one org sees its own rows. It is that it
does **not** see another's. Any test for org scoping needs at least two orgs
with overlapping data, asserting on absence as well as presence, and on
cross-org writes affecting nothing. `rls.integration.test.ts` and
`rlsHttp.integration.test.ts` are the models.

## SQLite

SQLite has no row-level security and no `ALTER COLUMN`, so it is a single
organization, for development and test only. Its `org_id`
columns keep the fixed default org, and the system-path functions go through the
adapter itself. Multi-tenancy is a Postgres feature.

For running a single install, see [install-vps.md](./install-vps.md).

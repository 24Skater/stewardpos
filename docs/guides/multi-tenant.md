# Single-tenant to multi-tenant

StewardPOS runs one shop per install. This describes what is already in place
for a second one, what deliberately is not, and what to do when a second one
actually arrives.

## What exists now

**An `organizations` table** (`id`, `name`, `slug`, `created_at`), seeded with a
single row:

```
id    00000000-0000-0000-0000-000000000001
name  Default Organization
slug  default
```

The id is fixed rather than generated. `authenticate` falls back to it without a
database lookup, and it lets migration 014 be idempotent across environments.

**A nullable `org_id` on 20 tenant-scoped tables**, each indexed:

```
products            product_variants   orders           order_items
customers           services           quotes           quote_items
discount_types      promo_codes        returns          return_items
audit_logs          roles              users            settings
categories          payments           store_credits    cash_drawer_sessions
```

Every existing row has `org_id IS NULL`, meaning the default org. `settings` is
included even though it stays a single row for v1 — adding the column later
would mean another migration against a live table, and an unused column costs
nothing.

**`req.orgId` on every authenticated request**, and an `orgId` claim in the JWT.
It resolves in this order:

1. the user's stored `org_id`
2. the token's `orgId` claim
3. `DEFAULT_ORG_ID`

The stored value wins over the claim for the same reason roles are reloaded on
every request rather than read from the token: a token outlives a change, and
moving a user between organizations should not wait for it to expire. The
fallback exists because tokens minted before organizations existed carry no
claim and are live in the wild until they expire.

It is **always populated** on an authenticated request. Code that eventually
reads it never has to decide what an absent tenant means.

## What does not exist, and why

**No query is scoped by `org_id`.** Nothing filters, and nothing sets the column
on insert.

This is a deliberate stopping point, not unfinished work. On a single-org
install, a correctly scoped query and a completely broken one return identical
results — there is no second tenant whose rows could wrongly appear or wrongly
vanish. Landing the filtering now would mean touching every read and write in
both adapters, with no observable behaviour to verify against and a failure mode
(one query missed, one tenant seeing another's orders) that is invisible until
the day it is catastrophic.

The column is reversible and free. The filtering is neither. So the shape lands
now, and the scoping lands per table, with tests, when there is something to
test it against.

Also absent: org-scoped login, a provisioning API, and per-org settings. Each is
listed below.

## Adding the second organization

Roughly in order. Each step is independently shippable.

**1. Backfill and tighten.** ✅ **Done — migration 026 (Postgres only).**

Set `org_id` to the default org on every existing row, give the column that
value as its `DEFAULT`, and only then make it `NOT NULL`. All three parts, in
that order.

> **The order is not a style preference.** An earlier version of this guide said
> to backfill and then set `NOT NULL`, describing it as "a no-op" on a
> single-org install. It is not a no-op — it is an outage. **Not one of the
> forty-four `INSERT` statements in the two adapters names `org_id`**, so the
> constraint rejects every write the application makes:
>
> ```
> ERROR:  null value in column "org_id" of relation "customers"
>         violates not-null constraint
> ```
>
> The `DEFAULT` is what makes the constraint survivable: existing writes keep
> working and land in the default org, while an explicit `org_id` still wins.

What migration 026 does, per table:

```sql
UPDATE       products SET org_id = '00000000-0000-0000-0000-000000000001' WHERE org_id IS NULL;
ALTER TABLE  products ALTER COLUMN org_id SET DEFAULT '00000000-0000-0000-0000-000000000001';
ALTER TABLE  products ALTER COLUMN org_id SET NOT NULL;
```

**It changes no behaviour.** On a single-org install the `DEFAULT` satisfies the
constraint on every write, so the application is bit-for-bit identical before
and after — which is exactly what made it safe to land ahead of the scoping
work rather than as part of it. Verified by running the full adapter
integration suite (379 tests) against the constrained schema.

Fully reversible while the `DEFAULT` is in place:

```sql
ALTER TABLE <t> ALTER COLUMN org_id DROP NOT NULL;
ALTER TABLE <t> ALTER COLUMN org_id DROP DEFAULT;
```

Two tests keep this honest: `orgIdWriteCoverage.test.ts` fails if a migration
makes `org_id` `NOT NULL` on a table whose inserts neither set it nor have a
default, and `orgIdRequired.integration.test.ts` asserts the constraint, the
default, and the blind write against a real database.

### SQLite does not get this, and will not

SQLite has no `ALTER TABLE ... ALTER COLUMN`, so neither the constraint nor the
default can be added to an existing column:

```
sqlite> ALTER TABLE customers ALTER COLUMN org_id SET NOT NULL;
Error: near "ALTER": syntax error
```

The alternatives were a twenty-table rebuild (create, copy, drop, rename, twice
per table, against a shop's only copy of its data) or twenty `AFTER INSERT`
triggers. The trigger version was written and tested — it works — and rejected:
it emulates the `DEFAULT` but not the `NOT NULL`, it costs an extra `UPDATE` per
`INSERT` on the checkout path, and twenty invisible triggers are a worse thing
to inherit than a documented difference.

**So multi-tenancy is a Postgres feature.** That is not a workaround; it is the
honest end state, because the destination of this whole sequence is row-level
security and SQLite has none. A SQLite install is a single shop, which is the
supported way to run one.

The adapters do not diverge in behaviour, only in what they store: every
org-scoped query reads through `COALESCE(org_id, <default org>)` and
`authenticate` falls back to the same value, so a `NULL` on SQLite and the
default org id on Postgres mean the same thing to every consumer.

**2. Scope reads, one table at a time.** Add `org_id = $n` to each adapter read.
Start with `products`, `orders`, and `customers` — the tables a leak would
matter most on.

The org reaches the database through an async-local store
(`services/orgContext.ts`), not through an `orgId` argument on every method.
This guide used to forbid that, because a background job has no request and
would *silently* read the wrong tenant. That reason no longer holds. On
Postgres, every statement goes through a pool wrapper that runs it in a
transaction which first sets `app.org_id` from the store, with
`set_config(..., true)` so the setting ends with the transaction and cannot
leak to the next borrower of a pooled connection. A statement with no org in
the store throws `OrgContextMissingError` before it reaches a connection; there
is no fallback to the default org. Once row-level security is forced, with
`org_id` defaults that read the same setting, a missing org fails loudly
everywhere: the wrapper throws, reads return nothing and inserts error.

So the rules are: requests get their org from `authenticate` (or the register
or display token middleware), which run the rest of the request inside
`runWithOrg`. Jobs loop over `listOrgIds()` and run each org inside
`runWithOrg`. Lookups that happen before an org is known (password login, API
keys, register and display pairing and tokens, the webhook delivery claim, the
org list) are named functions in `services/systemDb.ts`, on a separate pool as
the `system` role; nothing else may use that pool, and a test checks it.

**3. Scope writes.** Set `org_id` on every insert from `req.orgId` — forty-four
statements across the two adapters, none of which names the column today.

**Done in migration 056: the `DEFAULT` now reads the request's org.** Every tenant
table has `org_id NOT NULL DEFAULT current_setting('app.org_id')::uuid`, with no
`missing_ok`. An insert made with no org context raises an error instead of
filing a row under a guessed org, and the pool wrapper sets the setting on every
statement, so the inserts that never name `org_id` land in the request's org
without any adapter change. The 18 tables that had no `org_id` gained it,
backfilled from the parent row (a `register_credentials` row takes its
register's org, a `refund_transactions` row its return's), and rows with no
parent (`loyalty_programs`, `webhook_events`) went to the default org.

**4. Org-scoped login.** Email is currently unique globally. Two organizations
will eventually both want `manager@`, so uniqueness has to become
`(org_id, email)`, and the login form needs to identify the organization —
by slug in the URL, a subdomain, or a field. Until then, treat email as globally
unique and say so.

**The cost of the global `users.email`:** a signup whose address already belongs
to a user in another organization is refused, which tells the person (or whoever
is probing) that the address exists somewhere on the platform. Accepted until
login is org-scoped. Every other natural key is already per org (migration 056):
`roles.name`, `categories.name`, `discount_types.code`, `promo_codes.code`,
`returns.return_number`, `store_credits.code` and `gift_cards.code_hash` are
unique on `(org_id, ...)`, so two churches can both have a "Coffee" category or a
gift card with the same code hash.

**Known limit, composite foreign keys.** A child row's foreign key to its parent
does not include `org_id`, and foreign key checks bypass row-level security, so a
row could point at another org's UUID. UUIDs are not guessable, and T-50's
`WITH CHECK` still pins the row's own org. Add composite keys if a real path to a
foreign id appears.

**5. Provisioning.** An endpoint that creates an organization along with its
first admin, its default roles, and its settings row. Today the seeder does this
for exactly one org at startup; provisioning is that logic made callable and
parameterised by org.

**6. Per-org settings (done in 056).** `settings` is one row per org: the
`id = 1` check is gone, `org_id` is unique, `id` is a surrogate key, and
`getSettings`/`updateSettings` read and upsert by `org_id`. SQLite stays a single
row with `id = 1`. The settings audit entry now uses the org id as its entity id
(`SINGLETON_ENTITY_ID` is removed).

**7. Uploads.** Files land in one shared directory. Prefix keys with the org id
before a second tenant can upload, or one shop's product photos sit beside
another's — see the object-storage note in the Phase 4 plan, which becomes relevant
at the same point for the same reason.

## Testing a change to any of this

The thing worth testing is not that one org sees its own rows. It is that it
does **not** see another's. Any test for org scoping needs at least two orgs
with overlapping data, asserting on absence as well as presence — a single-org
test passes just as happily against code that ignores `org_id` entirely.

---

## Verified against the schema

The table list above was checked against `backend/migrations/postgres/014_org_tenancy.sql`
on 2026-08-16: twenty tables, each gaining a nullable `org_id` and an index, plus
the fixed default organisation. It matches.

What has not changed is the important part — **no query filters on `org_id` yet**.
The column is the foundation, not the feature. See the ordering above before
assuming any of this is enforced.

For running the single-tenant install this describes, see
[install-vps.md](./install-vps.md).

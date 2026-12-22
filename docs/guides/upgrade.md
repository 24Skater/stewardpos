# Upgrading

Taking a new version of StewardPOS. Migrations run automatically when the
backend starts, so an upgrade is three commands — but take a backup first, every
time, because a migration is the one step that cannot be undone by restarting.

---

## The procedure

```bash
cd /srv/stewardpos

# 1. Back up. Every time. This is the step people skip.
./scripts/backup.sh

# 2. Take the new code
git pull

# 3. Rebuild and restart
docker compose -f docker-compose.prod.yml up -d --build
```

The backend's entrypoint applies any pending migrations before the server
starts. Watch it:

```bash
docker compose -f docker-compose.prod.yml logs -f backend
```

You are looking for `Running database migrations`, then either
`No new migrations to apply` or a line per migration applied, and then
`Starting server`.

## Upgrading from a version without database roles

Older installs connected to Postgres as one all-powerful user. The backend now
connects as an **app role** that owns nothing and cannot change the schema, and
runs migrations as the **owner** (your existing `POSTGRES_USER`). A third
**system role** is used for sign-in and device lookups that happen before an
organization is known, so the backend needs its credentials too. The backend refuses to start if the
owner and app users are the same.

Before step 3, add two passwords to `.env`, each different from
`POSTGRES_PASSWORD` and from each other:

```bash
openssl rand -base64 32   # DB_APP_PASSWORD
openssl rand -base64 32   # DB_SYSTEM_PASSWORD
```

With Postgres, `DB_HOST`, `DB_NAME`, `DB_USER` and `DB_PASSWORD` must all be
set (the backend no longer falls back to the driver's defaults), and
`DB_SYSTEM_USER` / `DB_SYSTEM_PASSWORD` must stay set on the running server: the
first-run check reads through the system role and answers 503 without it. At
start the backend also refuses a `DB_USER` that is a superuser, bypasses
row-level security, belongs to another role or owns anything.

Then `up -d --build` as usual. The entrypoint's migrate step runs once as the
owner, creates both roles, grants them access to every table, and the server
starts as the app role. Nothing in your data changes, and the owner's password
does not change. Anything you run by hand against the database (reports,
`psql`) should use the owner (`POSTGRES_USER`) from now on.

Managed Postgres or your own compose file: set `DB_USER` and `DB_PASSWORD` to a
new app role, `DB_OWNER_USER` and `DB_OWNER_PASSWORD` to your existing
administrative user, and `DB_SYSTEM_USER` and `DB_SYSTEM_PASSWORD` to a third
name. The owner needs superuser-equivalent rights: `CREATEROLE` to create the
two roles, and permission to grant `BYPASSRLS`, which Postgres only lets a
superuser do. The bundled Postgres container's user is a superuser, so the
Compose stacks need nothing more.

**Migration 056 (tenant schema).** It adds `org_id` to 18 tables and changes the
default and keys on about 70, all in one transaction, so it holds `ACCESS EXCLUSIVE`
locks on those tables and rewrites the 18 until it commits. Run it in a quiet
period on a large install (back up first, as always).

**Migration 057 (row-level security).** It enables and forces RLS on every tenant
table and builds the 23 missing `org_id` indexes with plain `CREATE INDEX`, not
`CONCURRENTLY`, so writes to each of those tables pause while its index builds.
Brief on a normal install; on a large one, run it alongside 056 in the same quiet
period. After it, the server refuses to start unless RLS is in force on every
tenant table (see [multi-tenant.md](./multi-tenant.md)).

**Managed Postgres (RDS, Cloud SQL and similar).** The administrative user these
services hand you is usually not a true superuser (RDS's `rds_superuser`, Cloud
SQL's `cloudsqlsuperuser`), and some providers refuse `BYPASSRLS` altogether.
If the migrate step fails creating a role, create the app and system roles
yourself with the attributes in `docs/guides/deploy-alternatives.md`; the
migrator then only re-applies grants, and the owner needs just ownership of the
tables. The migrator also refuses an existing app or system role that belongs
to another role or owns anything, so pick fresh names rather than reusing a
privileged user. Passwords are sent to Postgres as SCRAM-SHA-256 verifiers, not
plaintext.

## Verifying

```bash
docker compose -f docker-compose.prod.yml ps        # all running, backend healthy
curl -fsS https://$DOMAIN/api/health
```

Then, in the browser: sign in, ring up a test sale, and open **Reports** for
today. That exercises the register, the money path and the reporting queries —
the three things a schema change is most likely to disturb.

## When a migration fails

The backend **refuses to start**. That is deliberate: it used to log
"Migration failed, but continuing..." and serve anyway, which meant running
against a schema the code did not match. The symptom was scattered 500s on
whichever endpoint touched the missing column, far from the migration that
actually failed, and after the shop had started trading on it.

So a failed migration looks like a container that will not come up:

```bash
docker compose -f docker-compose.prod.yml logs backend | tail -40
```

**Do not work around it** by editing `schema_migrations` or forcing the server
up. Either:

- Fix the cause if the message identifies it (most often a manual schema change
  made outside a migration), or
- Roll back — below — and open an issue with the log.

Migrations are forward-only. There is no "down" step, by design: a half-applied
rollback on a live sales ledger is worse than the problem it was solving.

## Rolling back

You need the backup from step 1. This is why it is step 1.

```bash
# Return the code to the version that was working
git log --oneline -10          # find the commit you were on
git checkout <that-commit>

# Restore the data as it was before the upgrade
./scripts/restore.sh ./backups/<the-one-you-just-took>

docker compose -f docker-compose.prod.yml up -d --build
```

Restore the data as well as the code even if the migration appeared to fail
early. "Appeared to" is doing a lot of work in that sentence, and a partly
migrated database against older code is a worse position than a clean restore.

## Version pinning

Two ways, and the second is better once releases exist.

**Building from source** — `git pull` moves you between versions:

```bash
git checkout v1.0.0
docker compose -f docker-compose.prod.yml up -d --build
```

**Running published images** — set `IMAGE_TAG` in `.env`:

```bash
IMAGE_TAG=1.0.0
```

```bash
docker compose -f docker-compose.prod.yml pull
docker compose -f docker-compose.prod.yml up -d
```

No build, no toolchain, and a rollback is one line: put the previous tag back
and `up -d` again. Images are published to
`ghcr.io/24skater/stewardpos-{backend,frontend}` when a version tag is pushed.

Note that a release candidate is **not** tagged `latest`. An install that has not
pinned a version will not be pulled onto one by accident. Its GitHub release is
marked as a pre-release.

Read `CHANGELOG.md` before a major version. Anything that needs an operator
decision — a setting that changes meaning, a manual step — is called out there.

## Zero downtime

There isn't any, and the honest answer is that a single-VPS Compose install
cannot offer it: the backend restarts, and migrations hold a lock while they
run. Expect tens of seconds.

Upgrade when the shop is shut. If that is genuinely impossible, the smallest
window is `docker compose -f docker-compose.prod.yml build` first — which
changes nothing running — and then `up -d` once the images are ready.

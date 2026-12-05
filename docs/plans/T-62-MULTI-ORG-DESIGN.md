# T-62 design: one person, several organizations

Status: approved by the owner on 2026-12-03 (see "Owner decisions" at the end). Task: [T-62](./tasks/T-62-multi-org-accounts.md); the portfolio that depends on it: [T-63](./tasks/T-63-portfolio-dashboard.md). Source: PLAN.md owner decision 12.

Read against `origin/main` at e2b04bd and the open T-56 branch `feat/T-56-admin-invite` (PR #175).

## The problem

A volunteer who helps plant churches administers several church organizations. Today they cannot hold an account in more than one: `users.email` is globally unique (`001_initial_schema.sql`, kept global by `056_tenant_schema.sql` section 4), login is by email alone (`systemDb.findLoginUser` returns one `{ id, orgId }`), and provisioning answers 409 `owner_email_taken` for an address used elsewhere. Decision 12 asks for one login, a switcher, a portfolio page, and a click into each org.

## Constraints

- **Per-org RLS stays the isolation boundary.** Every tenant table keeps `org_id`, `FORCE` RLS and the one `tenant_isolation` policy. The app role never sees another org's rows, and nothing in this design gives it a way to.
- **Hosted orgs live on their own hosts.** `{slug}-stewardpos.app.<root>`. `assertHostMatchesOrg` refuses a session whose org is not the host's org, with a plain 401. That check is not weakened.
- **Standalone installs are unchanged.** One org, no `PLATFORM_*` variables, SQLite or Postgres. No new screen, step or variable appears for them.
- **Steward ID (Auth0) exists on the platform side.** The console has its own `users`, `accounts` (provider links) and `org_members` tables, and `docs/SSO.md` there says the provider answers who a human is, while each app answers what they may do. POS has no SSO yet; the decision record puts `POST /api/auth/sso/exchange` in Phase 4.
- **Device credentials stay per org.** PINs, till sessions, register and display tokens and API keys are never federated (`steward-platform/docs/SSO.md`, "Device and machine credentials are permanently exempt").

## What exists today

| Piece | Where | Scope |
|---|---|---|
| Account row: email, password hash, name, status | `users` (001) | one org (`users.org_id`, RLS) |
| Roles | `user_roles`, `roles` (per-org names since 056) | one org |
| PIN, PIN lockout, can_override | `users` (018) | one org |
| Password lockout | `users.password_failed_count`, `password_locked_until` (025) | one org |
| Forced password change | `users.must_change_password` (058) | one org |
| First-admin invite | `user_invites` (T-56, migration 067 on the branch) | one org |
| Session | JWT `{ id, email, roleIds, orgId, ... }` in the browser's `localStorage` (`src/lib/auth-store.ts`), so per origin, so per org host | one org |
| Session check | `authenticate` reloads the user by email inside `runWithOrg(orgId)` on every request and refuses an inactive user | one org |
| System path | `services/systemDb.ts`, BYPASSRLS role, named functions only | all orgs |

Eighteen migrations reference `users(id)` (orders, shifts, time entries, audit, invites, and more). Any design that moves or merges `users` rows would have to rewrite those foreign keys in every org.

## Options

### (a) A global `identities` table on the system path, per-org `users` linked to it

A new table, with no `org_id`, holds what is personal and global: the sign-in email, the password hash, the password lockout and the forced-change flag. Only the system role can read or write it. Each org keeps its own `users` row (roles, PIN, status, name as that org knows it), now with `identity_id`. One identity, many `users` rows, at most one per org.

- For: every foreign key to `users(id)` stays as it is. RLS on `users` is unchanged. A PIN stays per org because it already lives on the per-org row. The identity is the natural place to attach an Auth0 subject in Phase 4. Standalone gets a 1:1 identity per user and notices nothing.
- Against: a new global table that holds credentials, so the system path grows (a handful of named functions, some of them writes). The app role must be denied it explicitly, because `dbRoles.grantTo` grants every table to the app role today.

### (b) Delegate identity to the console and Auth0, map the subject to per-org users

POS would trust a Steward ID token (via the Phase 4 exchange) and map `sub` to a `users` row in each org. The console's `org_members` would say which orgs a person belongs to.

- For: one identity for every Steward app; no password in POS for these people.
- Against: standalone installs have no console, so POS needs its own login anyway, and so does every hosted cashier and time-clock volunteer who has no Steward ID. A console or Auth0 outage would lock a multi-org admin out of every till's back office; `steward-platform/docs/SSO.md` forbids exactly that and keeps local sign-in on. The console's roles (OWNER, ADMIN, MEMBER) are not POS roles, so membership and role would still live in POS. In practice (b) needs (a) underneath it.

### (c) Per-org users with duplicate emails allowed, plus a cross-org link

Drop the global unique, allow the same email in many orgs, each row with its own password, and add a link table between rows.

- For: the smallest schema change.
- Against: login by email finds several rows with possibly several passwords. Trying each one is an oracle and a lockout mess; asking the person which org first leaks membership. Switching needs the target org's password or a trust link between rows, and that link table is an identity table without a home for the credential. Password lockout would be per row, so an attacker gets N times the guesses.

## Recommendation

**Option (a).** A global `identities` table reachable only through `systemDb.ts`, with per-org `users` rows linked by `identity_id`. A session still carries one org at a time. Switching mints a 60-second, single-use hand-off token, redeemed on the target org's host, where the unchanged host check applies. The portfolio reads each org inside its own `runWithOrg`, after the system path lists the person's own memberships, and returns only fixed aggregates. Steward ID attaches to `identities` in Phase 4 as one more way to prove the identity, without replacing the password.

The rest of this document describes (a).

## Schema

New migration (number taken at merge, STANDARDS 6), Postgres and SQLite:

```sql
CREATE TABLE identities (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  email VARCHAR(255) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  password_failed_count INTEGER NOT NULL DEFAULT 0,
  password_locked_until TIMESTAMP,
  must_change_password BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX identities_email ON identities (lower(email));

ALTER TABLE users ADD COLUMN identity_id UUID REFERENCES identities(id);
ALTER TABLE users ADD CONSTRAINT users_org_identity UNIQUE (org_id, identity_id);
ALTER TABLE users DROP CONSTRAINT users_email_key;
CREATE UNIQUE INDEX users_org_email ON users (org_id, lower(email));
```

- `identities` has no `org_id`, so it goes on the catalogue test's allowlist (`rls.integration.test.ts`) and the startup check's, next to `organizations` and `schema_migrations`, with a note why.
- The app role gets no privilege on it. `dbRoles.grantTo` grants every table, so the migrator runs `REVOKE ALL ON identities FROM <app>` after the grants, on every migrate. `dbSelfCheck.ts` refuses to start if the app role holds any privilege on `identities`. A test checks both.
- `users.identity_id` is nullable. A row with no identity is an unlinked local account: a till-only cashier who signs in by PIN only, or a person invited but not yet accepted. Only linked rows can sign in with a password.
- `users.password_hash`, `password_failed_count`, `password_locked_until` and `must_change_password` stop being read once login moves to identities. They stay for one release so the migration can be rolled back, then a later migration drops them (and makes `password_hash` nullable now, so new rows need no fake hash).
- SQLite gets the same table and column, so both adapters run one code path (STANDARDS 7). It has one org, so every identity there has exactly one linked row.

### Migrating existing data

Today `users.email` is unique across every org, so the backfill is one identity per existing user, with no merging:

1. Pre-check: if two `users` rows have emails that differ only by case, stop the migration and name them. An operator renames one. (Login does not lowercase today, so this is possible but unlikely.)
2. `INSERT INTO identities (id, email, password_hash, password_failed_count, password_locked_until, must_change_password) SELECT ...` from `users`, one per row, then set `users.identity_id`.
3. Swap the email unique for the per-org one, as above.

The migration runs as the owner role, which already sees every org. Every user keeps their password and their lockout state, and every session token keeps working: the token names the org and the email, and both still resolve.

Merging identities (one person who was given two different addresses) is not in scope. They keep two identities, the same as today.

## Login

`findLoginUser(email)` becomes `findLoginIdentity(email)`: the identity (id, hash, lockout, forced-change flag) plus its linked, active `users` rows as `[{ orgId, userId }]`. Then:

1. No identity: `burnPasswordComparison`, 401 "Invalid credentials" (unchanged).
2. `verifyPasswordLogin` runs against the identity, with the lockout on the identity. Failures and success are recorded by named system functions (`recordIdentityPasswordFailure`, `clearIdentityPasswordFailures`).
3. Pick the org. Hosted: the host's org. Standalone: the only linked row. If the identity has no active row in that org, answer the same 401 as a wrong password, after the comparison, so the endpoint does not reveal membership.
4. Inside `runWithOrg(orgId)`: load that `users` row, apply the till-only refusal, the active check and `updateUserLastLogin`, and mint the session, all as today.

The token shape does not change. `authenticate` still reloads the `users` row in the token's org on every request, and now also reads its `identity_id` into `req.user.identityId`. That column is on `users`, so RLS already allows it and no system call is added per request.

Hosted, a person always signs in on one of their org hosts. There is no neutral POS host and no org-less session: every request still runs in exactly one org.

## Switching orgs

Hosted only. On a standalone install the identity has one org, so the switcher never shows and the routes answer 404.

1. `GET /api/auth/orgs` (authenticated in org A) calls `listMembershipsForIdentity(req.user.identityId)` on the system path. It returns `[{ orgId, name, slug }]` for active linked rows only, and only for this identity. The current org is marked.
2. The person picks org B. `POST /api/auth/switch { orgId }` on host A checks, through the same system function, that the identity has an active row in B. Then, inside `runWithOrg(B)`, it loads that row and applies the login rules: active, not till-only, B entitled (`checkEntitlement`). If any check fails, it answers 404, the same as an org the person is not in.
3. Still in `runWithOrg(B)`, it inserts a hand-off row and returns `https://{slugB}-stewardpos.app.<root>/handoff#token=<token>`.
4. The browser navigates there. The page posts the token to `POST /api/auth/handoff` on host B. The server finds the row by token hash on the system path (`findHandoffByTokenHash`, the T-56 `findInviteByTokenHash` pattern), runs `assertHostMatchesOrg(req, handoff.orgId)` unchanged, and then in `runWithOrg(B)` spends it with one conditional `UPDATE ... SET used_at = NOW() WHERE used_at IS NULL AND expires_at > NOW()`. It reloads the `users` row, checks it is still active and still linked to the same identity, and mints a normal session for B.

```sql
CREATE TABLE session_handoffs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT current_setting('app.org_id')::uuid REFERENCES organizations(id),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ
);
-- plus FORCE RLS, tenant_isolation and an org-leading index, as STANDARDS 5 and 057 require
```

Why a stored, single-use token rather than a signed JWT carried across:

- A session token for A must stay useless on B. A token that worked on both hosts would be exactly the weakening the host check exists to prevent.
- Single use needs state anyway, and a stored row can be audited and expires on its own.
- 32 random bytes, only the SHA-256 stored, 60-second expiry, in the URL fragment so it never reaches a server log, a proxy or a `Referer`. It is bound to the target org and to one `users` row. It is not a credential on any other host.

The session on host A is untouched. Each host keeps its own token in its own `localStorage`, so a person can have two orgs open in two tabs. Signing out is per host, as today.

## Roles, PINs and lockout

| Thing | Scope after T-62 | Why |
|---|---|---|
| Roles and permissions | per org (`user_roles`, unchanged) | An admin in one church can be a cashier in another. |
| PIN, PIN lockout, can_override | per org (`users`, unchanged) | A PIN is typed in public; a PIN that opened every org's till would make one shoulder-surf a key to all of them. |
| Password | per identity | One login is the point of decision 12. |
| Password lockout | per identity | One password, so one counter. Per-row counters would give an attacker one set of guesses per org. |
| Forced password change | per identity | It is about the password. |
| Status (active, inactive) | per org | Each org decides who works there. |

Password change (`POST /api/auth/password`) verifies the current password against the identity and writes the new hash through a named system function. The change applies in every org at once, which is what a person expects of one password.

Admin actions on another person's password are the risky part, because an admin of org B must never be able to take over the account someone uses in org A:

- An org admin may set a password or clear a lockout (`PUT /api/admin/users/:id`, `resetPasswordFailures`) only when that identity is linked to no other org. That always holds on a standalone install, so standalone is unchanged.
- Otherwise the admin can only send a set-password link, by mail to the identity's own address. The link is never returned to the admin. A lockout clears on its own after 15 minutes.
- An org admin cannot change the email of a linked user (it is the identity's email). Changing an identity's email is not in scope.

## Adding a person who may already have an identity (T-56)

T-56 creates a `users` row plus a `user_invites` row, and the accept route sets a password. T-62 extends that, and makes it the only way to add a back-office person on a hosted org:

- **Hosted, `POST /api/admin/users`** creates an unlinked `users` row (roles as given) and an invite, and mails the link. The response has the same shape whether or not the address already has an identity, so an org admin learns nothing about other orgs. The admin no longer types a password for someone else (open question 2).
- **Accept, no identity for that email:** as T-56 today. The person chooses a password, the server creates the identity and links the row, in one transaction.
- **Accept, an identity exists:** the accept page asks the person to sign in with their existing password instead of choosing one. The server verifies it against the identity (with its lockout) and links the row. The existing password is never replaced through an invite, so an invite cannot take over an account.
- **Console provisioning with an `ownerEmail` that already has an identity** stops being a 409 `owner_email_taken`. It becomes an invite of the second kind. `inviteUrl` is still returned to the console, which is safe because that link can only link an identity the holder signs in with; it cannot set a password.
- **Till-only staff** (PIN only) are created as today, unlinked, with no invite. If they later need the back office, they are invited like anyone else.
- **Standalone** keeps the current form: the admin sets a password, and a new identity is created with the row.

A link is made only when the identity holder proves it (a password, or later a verified Steward ID). That matters for the switcher and the portfolio: an org cannot put itself on someone's list by typing their email.

## Portfolio reads (T-63)

`GET /api/portfolio`, authenticated in the current org, hosted or standalone (standalone shows one card):

1. `listMembershipsForIdentity(req.user.identityId)` on the system path returns the person's own active linked orgs: `orgId`, `name`, `slug`, `userId`. The org names come from here because the `organizations` policy hides other orgs from the app role, correctly.
2. For each org, with a concurrency limit of 4 and a 3-second timeout per org: `runWithOrg(orgId, ...)` loads that org's `users` row by id. It checks the row is active and has the same `identity_id`, computes that row's permissions, and only if it has `reports: read` computes the aggregates. Entitlement: REVOKED or never subscribed shows the card with its state and no figures.
3. The response per org is a fixed shape, `{ orgId, name, url, subscriptionState, figures: null | { salesTodayCents, salesTodayCount, openInvoicesCount, openInvoicesCents, activeMembers } }`, built from the same adapter methods each org's own dashboard uses, so the numbers match it.

What this guarantees:

- No cross-org SQL. The app role reads each org under that org's RLS, one org at a time. The only cross-org query is the membership list on the system path, keyed by this identity, returning ids, names and slugs.
- No raw rows leave the server for any org other than the current one: only the five numbers, and only where that org's own role grants reports.
- Authorization is re-derived per org per request from that org's `users` row, never from the session's org.
- The page is read-only. "Open" on a card is the switch flow above, so managing an org always happens on its own host, with its own session.

This is a deliberate, narrow exception to "the host names the org": a request on host A reads aggregates of org B. It is limited to this one read-only route and its fixed shape. Its authorization in B is the person's own active row and role in B, exactly what a session on B's host would check. A 60-second in-memory cache per identity keeps a refresh loop from fanning out to every org.

## Removal from an org

An org admin deactivates or deletes the person's `users` row, as today; `refuseLockout` still protects the last admin.

- `authenticate` refuses the row's sessions on the next request (an inactive row already does).
- The switcher, the portfolio and the hand-off redemption list or accept only active linked rows, so the org disappears from the person's list at once. A hand-off issued just before removal fails at redemption.
- The identity and the person's other orgs are untouched. An identity with no rows left stays, inert. It can sign in nowhere and is reused if the person is invited again.

The person leaving an org themselves is not in scope.

## Auditing

- Per org, in that org's `audit_logs` (RLS): invite issued and accepted (with "linked existing identity" or "new identity"), password set or changed, lockout cleared, `user.login` for a session that came from a hand-off. A hand-off entry records neither the source nor the target org (open question 4), so one org's admins do not learn which other churches a person serves.
- Operator log (structured logger, not visible to tenants): identity id, from org, to org, outcome for every switch and hand-off; identity id and count of orgs for every portfolio read. No tokens, emails or figures in logs.

## What the console must provide

Nothing blocks T-62.

- Provisioning: no contract change. POS stops sending `owner_email_taken` for an address that has an identity and sends an invite instead. The console's 409 handling stays valid for `slug_taken` and `slug_mismatch`.
- Later, for Steward ID in POS (Phase 4, not T-62): the existing Auth0 issuer and a POS client, `email_verified` honoured as `docs/SSO.md` requires, and the subject linked to `identities` through a POS `identity_providers(identity_id, provider, subject)` table. POS does not read the console's `org_members`. Membership in a POS org is that org's own `users` row, and the console's roles are not POS roles.
- Optional, later: the console's org page links to `{slug}-stewardpos.app.<root>` for each POS org a person belongs to. It is a convenience only, never an authorization.

## Security risks and mitigations

| Risk | Mitigation | Test |
|---|---|---|
| Cross-tenant leakage through the new global table | No `org_id`, no app-role grant (revoked on every migrate), startup refusal if the app role gains one, only named functions in `systemDb.ts`, which return the minimum columns. The existing grep test keeps the system pool inside `systemDb.ts`. | catalogue, grant, self-check |
| Cross-tenant leakage through the portfolio | Per-org `runWithOrg` reads under RLS, per-org role check, fixed five-number shape, membership list keyed by the caller's own identity | two-org portfolio tests |
| A session for org A used on org B's host | `assertHostMatchesOrg` unchanged; the hand-off token is not a session and works only on its target host | host tests |
| Hand-off token stolen or replayed | 60 s, single use, hash only, in the URL fragment, bound to one org and one `users` row, host-checked on redemption, row re-checked active and linked | replay, expiry, wrong-host tests |
| An org admin takes over an identity | Admins cannot set the password, clear the lockout or change the email of an identity linked to another org; invites to an existing identity require its current password; set-password links go to the identity's mail only | takeover tests |
| An org adds itself to someone's switcher or portfolio | Links are made only when the identity holder proves the identity | unaccepted-invite test |
| Account enumeration | Login 401 is the same for every failure, including "not a member here"; hosted adding a person answers the same either way. This removes today's `owner_email_taken` leak. | response-shape tests |
| One person locked out of every org by a guesser | Same exposure as today for one org: a 15-minute lock, plus the per-IP limiter (with `TRUST_PROXY`, T-54). Accepted. | existing lockout tests, on the identity |
| A password change leaves sessions alive on other hosts | As today: POS has no session store; tokens expire (24 h by default) (open question 5) | documented |
| The system path grows to include credential writes | Four named write functions, each one statement keyed by identity id; no generic query | grep test, unit tests |

## Test plan

Postgres integration, two orgs with overlapping data (the `rls.integration.test.ts` model: assert absence as well as presence):

- Migration: on a database seeded at the previous migration, every user gets one identity with the same hash and lockout state; old session tokens still authenticate; a case-only email collision stops the migration with the names.
- Grants: the app role cannot `SELECT` from `identities` with or without `app.org_id`; `dbSelfCheck` refuses a database where it can; re-running migrate keeps the revoke.
- One email in two orgs: login on A's host gives an A session, on B's host a B session; on a third org's host the same 401 as a wrong password.
- Switching: `/switch` to B then `/handoff` on B's host gives a session whose every read is B's (products, orders, settings) and none of A's; a hand-off token is refused on A's host, refused a second time, refused after 60 s, and refused if the B row was deactivated in between.
- Host check: a session token for A presented on B's host is 401 (the T-62 task's test).
- Removal: deactivating the B row ends B's sessions on the next request, drops B from `/orgs` and the portfolio, and leaves A working.
- Roles and PINs: admin in A and cashier in B; the PIN set in B does not open a till in A; the B role refuses back-office password login on B's host.
- Lockout: five wrong passwords on A's host lock sign-in on B's host too; clearing it from B is refused while A is linked.
- Takeover: B's admin cannot set the password or change the email of a person linked to A; an invite from B to that person's address cannot set a password, and links only after their current password.
- Enumeration: hosted `POST /api/admin/users` answers identically for a new address and for one with an identity.
- Provisioning: an `ownerEmail` that already has an identity gives 201 with an invite, not 409.
- Portfolio (T-63): lists only the caller's active linked orgs; a role without reports gets the card and `figures: null`; figures match each org's own dashboard; a REVOKED org shows no figures; the response contains no field outside the fixed shape.
- SQLite and standalone Postgres: login, password change and admin user creation behave as before; `/api/auth/orgs` and `/switch` answer 404 when not hosted.

Frontend (Vitest): the switcher shows only with two or more orgs; the hand-off page reads the fragment, posts it once, clears it from the address bar, and shows a plain error on failure.

## Implementation breakdown

T-62 (L in PLAN.md) becomes four PRs, in order. Each leaves `main` green and ships its docs and CHANGELOG line (STANDARDS 21).

| ID | Scope | Diff | Depends on |
|---|---|---|---|
| T-62a | Identities schema (with `session_version`), backfill, app-role revoke, catalogue allowlist, self-check, SQLite twin. No behaviour change. Migrations 069 Postgres / 067 SQLite. The global `users.email` unique stays: five `ON CONFLICT (email)` inserts and `owner_email_taken` rely on it, so the per-org swap moves to T-62c. | M | T-56 merged |
| T-62b | Login, password change and lockout on the identity; `findLoginIdentity` and the named write functions; the admin password and lockout rules for multi-org identities; the session version check (decision 5). Every path that creates a `users` row with a password also creates or links its identity, through the system path: from T-62a a trigger refuses any `identity_id` write by a role without BYPASSRLS. Until T-62b ships, password changes, resets, invite accepts and lockouts still write only to `users`, so T-62b's migration links rows created since T-62a **and re-copies `password_hash`, `password_failed_count`, `password_locked_until` and `must_change_password` from each linked `users` row into its identity**, or a password changed in between would revert to the old one. | M | T-62a |
| T-62c | Adding people: hosted admin user creation by invite; `users.email` unique becomes per org, and the `ON CONFLICT (email)` inserts follow it; accept for an existing identity by signing in; provisioning sends an invite, not `owner_email_taken`. Docs: `multi-tenant.md` known limits, `PLATFORM.md`, `hosted-provisioning.md`. | M | T-62b |
| T-62d | `GET /api/auth/orgs`, `POST /api/auth/switch`, `POST /api/auth/handoff`, `session_handoffs`, the switcher in the header and the `/handoff` page. | M | T-62c |
| T-63 | Portfolio as specified above (task file amended to point here). | M | T-62d |

## Owner decisions (2026-12-03)

1. **Approved: option (a).** A global `identities` table on the system path, with per-org `users` rows linked by `identity_id`.
2. **Approved: invite only on hosted orgs.** Back-office staff join hosted orgs only by invite link. Standalone keeps the current form.
3. **Approved: the portfolio figures as listed.** They are today's sales (total and count), open invoices (count and amount due), active members and subscription state. "Members" means active memberships (T-36).
4. **Approved: no cross-org disclosure.** Admins never see which other orgs their people belong to, a switch's audit entry names neither side, and the user list has no "also in" marker.
5. **Add the per-identity session version.** A password change, a reset or a lockout bumps `identities.session_version`. Each session carries the version it was minted with, and a request whose version is stale is refused with 401 on every org host. This costs one indexed system-path read per authenticated request. It lands in T-62b with the login change.
6. **Approved: Steward ID stays separate.** It is a Phase 4 task that links to `identities`, and T-62 does not wait for it.

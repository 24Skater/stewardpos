import { Pool } from 'pg';
import type { DatabaseAdapter } from './database';
import {
  PostgresAdapter,
  mapApiKeyForAuth,
  mapCustomerDisplay,
  mapRegisterCredential,
} from '../adapters/db/PostgresAdapter';
import type { DbRow, IdentityAuthState, LoginIdentity } from '../adapters/db/types';
import type { DueDelivery } from './webhookDelivery';
import { systemPoolConfig } from './dbPools';
import { DEFAULT_ORG_ID } from './orgContext';

/**
 * The system path: lookups that must run before an organization is known, or across all of them.
 *
 * In Postgres they run as the BYPASSRLS system role on a small pool of their own, and this module is
 * the only one that uses that pool (a test greps for it). Only these named functions exist; there is
 * no generic query. Each lookup returns the org, and the caller does everything after it inside
 * `runWithOrg`.
 *
 * Any other adapter (SQLite) has one organization and no roles, so the same lookups go through the
 * adapter itself.
 */

const SYSTEM_POOL_MAX = 3;

let pool: Pool | null = null;

function systemPool(): Pool {
  pool ??= new Pool({ ...systemPoolConfig(), max: SYSTEM_POOL_MAX });
  return pool;
}

async function rows(text: string, values: unknown[]): Promise<DbRow[]> {
  return (await systemPool().query(text, values)).rows as DbRow[];
}

/** Single-org adapters (SQLite): a row without an org_id is the default org's. */
const singleOrgOf = (row: DbRow): string => String(row.orgId ?? row.org_id ?? DEFAULT_ORG_ID);

/** Postgres rows: org_id is NOT NULL, so a row without one is a bug to surface, never a default org. */
function orgOf(row: DbRow): string {
  const orgId = row.orgId ?? row.org_id;
  if (orgId == null) throw new Error('A system lookup returned a row with no org_id');
  return String(orgId);
}

export type { IdentityAuthState, LoginIdentity };

export interface LoginUser {
  id: string;
  orgId: string;
}

/**
 * The org of the users row with this email. Only for a session token minted before tokens named their
 * org; sign-in itself goes through findLoginIdentity. users.email is unique per org (T-62c), so an address
 * held in several orgs names none of them: that is null, never a guess.
 */
export async function findLoginUser(adapter: DatabaseAdapter, email: string): Promise<LoginUser | null> {
  if (!(adapter instanceof PostgresAdapter)) {
    const user = await adapter.getUserByEmail(email);
    return user ? { id: String(user.id), orgId: singleOrgOf(user) } : null;
  }
  const found = await rows('SELECT id, org_id FROM users WHERE email = $1 LIMIT 2', [email]);
  return found.length === 1 ? { id: String(found[0].id), orgId: orgOf(found[0]) } : null;
}

const epochMs = (value: unknown): number | null => (value == null ? null : new Date(value as string).getTime());

const toMemberships = (value: unknown) => (value as { orgId: string; userId: string }[]).map((m) => ({ orgId: String(m.orgId), userId: String(m.userId) }));

/**
 * Login is by email alone: the identity holding that address (case-insensitively) with the users rows
 * linked to it, one per org: active ones as `memberships`, the rest as `inactiveMemberships` (T-62b, T-62e). Credentials live here, not on users.
 */
export async function findLoginIdentity(adapter: DatabaseAdapter, email: string): Promise<LoginIdentity | null> {
  if (!(adapter instanceof PostgresAdapter)) return adapter.identityStore().findLoginIdentity(email);
  const [i] = await rows(
    `SELECT i.*, COALESCE(json_agg(json_build_object('orgId', u.org_id, 'userId', u.id)) FILTER (WHERE u.status = 'active'), '[]') AS memberships,
            COALESCE(json_agg(json_build_object('orgId', u.org_id, 'userId', u.id)) FILTER (WHERE u.id IS NOT NULL AND u.status IS DISTINCT FROM 'active'), '[]') AS inactive_memberships
       FROM identities i LEFT JOIN users u ON u.identity_id = i.id
      WHERE lower(i.email) = lower($1) GROUP BY i.id`,
    [email]
  );
  if (!i) return null;
  return {
    id: String(i.id),
    email: String(i.email),
    passwordHash: String(i.password_hash),
    passwordFailedCount: Number(i.password_failed_count),
    passwordLockedUntil: epochMs(i.password_locked_until),
    mustChangePassword: i.must_change_password === true,
    sessionVersion: Number(i.session_version),
    memberships: toMemberships(i.memberships),
    inactiveMemberships: toMemberships(i.inactive_memberships),
  };
}

/** One failed password. A lock (`lockedUntil` set) also ends the identity's sessions, in every org. */
export async function recordIdentityPasswordFailure(
  adapter: DatabaseAdapter,
  identityId: string,
  failure: { failedCount: number; lockedUntil: number | null }
): Promise<void> {
  if (!(adapter instanceof PostgresAdapter)) {
    return adapter.identityStore().recordPasswordFailure(identityId, failure.failedCount, failure.lockedUntil);
  }
  await rows(
    'UPDATE identities SET password_failed_count = $2, password_locked_until = $3, session_version = session_version + $4::int WHERE id = $1',
    [identityId, failure.failedCount, failure.lockedUntil == null ? null : new Date(failure.lockedUntil), failure.lockedUntil == null ? 0 : 1]
  );
}

/** A good sign-in, or an admin unlock: counter and lock cleared. Sessions are untouched. */
export async function clearIdentityPasswordFailures(adapter: DatabaseAdapter, identityId: string): Promise<void> {
  if (!(adapter instanceof PostgresAdapter)) return adapter.identityStore().clearPasswordFailures(identityId);
  await rows('UPDATE identities SET password_failed_count = 0, password_locked_until = NULL WHERE id = $1', [identityId]);
}

/** A new password, for every org at once. Clears the lock and the forced change; ends every older session. */
export async function setIdentityPassword(adapter: DatabaseAdapter, identityId: string, passwordHash: string): Promise<void> {
  if (!(adapter instanceof PostgresAdapter)) return adapter.identityStore().setPassword(identityId, passwordHash);
  await rows(
    `UPDATE identities SET password_hash = $2, password_failed_count = 0, password_locked_until = NULL,
       must_change_password = false, session_version = session_version + 1 WHERE id = $1`,
    [identityId, passwordHash]
  );
}

/** The one indexed read every authenticated request makes: the session version and the forced-change flag. */
export async function getIdentityAuthState(adapter: DatabaseAdapter, identityId: string): Promise<IdentityAuthState | null> {
  if (!(adapter instanceof PostgresAdapter)) return adapter.identityStore().authState(identityId);
  const [i] = await rows('SELECT session_version, must_change_password FROM identities WHERE id = $1', [identityId]);
  return i ? { sessionVersion: Number(i.session_version), mustChangePassword: i.must_change_password === true } : null;
}

/** Whether the identity has a users row (active or not) in an org other than `orgId`. SQLite has one org. */
export async function identityHasOtherOrgs(adapter: DatabaseAdapter, identityId: string, orgId: string): Promise<boolean> {
  if (!(adapter instanceof PostgresAdapter)) return false;
  return (await rows('SELECT 1 FROM users WHERE identity_id = $1 AND org_id <> $2 LIMIT 1', [identityId, orgId])).length > 0;
}

/** Password lock expiry (epoch ms) per identity, for the admin user list. */
export async function listIdentityLockouts(adapter: DatabaseAdapter, identityIds: string[]): Promise<Map<string, number | null>> {
  if (identityIds.length === 0) return new Map();
  if (!(adapter instanceof PostgresAdapter)) return adapter.identityStore().lockouts(identityIds);
  const found = await rows('SELECT id, password_locked_until FROM identities WHERE id = ANY($1::uuid[])', [identityIds]);
  return new Map(found.map((r) => [String(r.id), epochMs(r.password_locked_until)]));
}

/**
 * Links a freshly created users row to an identity made from its own credentials, and returns the
 * identity id. Null when the address is already taken by another person's identity (an identity that
 * some other row links to, even one differing only by case): the caller must discard its row. An
 * identity nobody links to any more (its person was deleted) is taken over, reset to the new row's
 * credentials; nobody could sign in to it. A row that is already linked just returns its identity.
 */
export async function ensureIdentityForUser(adapter: DatabaseAdapter, userId: string): Promise<string | null> {
  if (!(adapter instanceof PostgresAdapter)) return adapter.identityStore().ensureForUser(userId);
  const client = await systemPool().connect();
  try {
    await client.query('BEGIN');
    const [u] = (await client.query('SELECT * FROM users WHERE id = $1 FOR UPDATE', [userId])).rows as DbRow[];
    if (!u) throw new Error('No such user to link');
    if (u.identity_id) {
      await client.query('COMMIT');
      return String(u.identity_id);
    }
    const [taken] = (await client.query('SELECT id FROM identities WHERE lower(email) = lower($1) FOR UPDATE', [u.email])).rows as DbRow[];
    const linked = taken && (await client.query('SELECT 1 FROM users WHERE identity_id = $1', [taken.id])).rows.length > 0;
    if (linked) {
      await client.query('ROLLBACK');
      return null;
    }
    const values = [u.email, u.password_hash, u.password_failed_count, u.password_locked_until, u.must_change_password];
    const identityId = String(
      taken
        ? (
            await client.query(
              `UPDATE identities SET email = $1, password_hash = $2, password_failed_count = $3, password_locked_until = $4,
                 must_change_password = $5, session_version = session_version + 1 WHERE id = $6 RETURNING id`,
              [...values, taken.id]
            )
          ).rows[0].id
        : (
            await client.query(
              `INSERT INTO identities (email, password_hash, password_failed_count, password_locked_until, must_change_password)
               VALUES ($1, $2, $3, $4, $5) RETURNING id`,
              values
            )
          ).rows[0].id
    );
    await client.query('UPDATE users SET identity_id = $1 WHERE id = $2', [identityId, userId]);
    await client.query('COMMIT');
    return identityId;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    // Two creations racing on one address: the loser of identities_email is simply "taken".
    if ((error as { code?: string }).code === '23505') return null;
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Links an unlinked users row to an identity whose holder has just proved it (the invite accept signs in
 * with its password first). Only a row of `orgId` with no identity and the same address (case aside) is
 * linked, and the row takes the identity's spelling of the address, which sign-in looks it up by. False
 * when none matches, or the identity already has a row in that org.
 */
export async function linkUserToIdentity(adapter: DatabaseAdapter, orgId: string, userId: string, identityId: string): Promise<boolean> {
  if (!(adapter instanceof PostgresAdapter)) return adapter.identityStore().linkUser(userId, identityId);
  try {
    const linked = await rows(
      `UPDATE users u SET identity_id = i.id, email = i.email FROM identities i
        WHERE u.id = $1 AND u.org_id = $2 AND i.id = $3 AND u.identity_id IS NULL AND lower(u.email) = lower(i.email)
        RETURNING u.id`,
      [userId, orgId, identityId]
    );
    return linked.length > 0;
  } catch (error) {
    // users_org_identity: the identity already has a row in this org.
    if ((error as { code?: string }).code === '23505') return false;
    throw error;
  }
}

export interface OrgMembership {
  orgId: string;
  userId: string;
  name: string;
  slug: string;
}

/**
 * The orgs where this identity has an active users row, by org name: the caller's own list for the
 * switcher, never anyone else's. Hosted Postgres only: SQLite has one org, nothing to switch to.
 */
export async function listMembershipsForIdentity(adapter: DatabaseAdapter, identityId: string): Promise<OrgMembership[]> {
  if (!(adapter instanceof PostgresAdapter)) return [];
  const found = await rows(
    `SELECT u.id AS user_id, u.org_id, o.name, o.slug FROM users u JOIN organizations o ON o.id = u.org_id
      WHERE u.identity_id = $1 AND u.status = 'active' ORDER BY o.name, o.id`,
    [identityId]
  );
  return found.map((r) => ({ orgId: orgOf(r), userId: String(r.user_id), name: String(r.name), slug: String(r.slug) }));
}

/**
 * The org a hand-off code belongs to, by the SHA-256 of the code. Whether it is used, expired or still
 * for the same person is decided by the caller, inside that org, with one atomic update.
 */
export async function findHandoffByTokenHash(adapter: DatabaseAdapter, tokenHash: string): Promise<{ id: string; orgId: string } | null> {
  if (!(adapter instanceof PostgresAdapter)) return null;
  const [handoff] = await rows('SELECT id, org_id FROM session_handoffs WHERE token_hash = $1', [tokenHash]);
  return handoff ? { id: String(handoff.id), orgId: orgOf(handoff) } : null;
}

/** The active key with this prefix, as `getApiKeyByPrefix` returns it, plus its `orgId`. */
export async function findApiKeyByPrefix(adapter: DatabaseAdapter, prefix: string): Promise<DbRow | null> {
  if (!(adapter instanceof PostgresAdapter)) {
    const key = (await adapter.getApiKeyByPrefix(prefix)) as DbRow | null;
    return key ? { ...key, orgId: singleOrgOf(key) } : null;
  }
  const [key] = await rows('SELECT k.* FROM api_keys k WHERE k.key_prefix = $1 AND k.is_active = true', [prefix]);
  return key ? { ...mapApiKeyForAuth(key), orgId: orgOf(key) } : null;
}

export type CredentialKind = 'pairing' | 'token';

/** Every register credential sharing this pairing-code or token prefix, each with its register's `orgId`. */
export async function findRegisterCredentialsByPrefix(
  adapter: DatabaseAdapter,
  kind: CredentialKind,
  prefix: string
): Promise<DbRow[]> {
  if (!(adapter instanceof PostgresAdapter)) {
    const found =
      kind === 'pairing'
        ? await adapter.getPairingCredentialsByPrefix(prefix)
        : await adapter.getRegisterCredentialsByTokenPrefix(prefix);
    return found.map((row) => ({ ...row, orgId: DEFAULT_ORG_ID }));
  }
  const column = kind === 'pairing' ? 'pairing_code_prefix' : 'token_prefix';
  const found = await rows(
    `SELECT c.*, r.org_id AS register_org_id FROM register_credentials c
     JOIN registers r ON r.id = c.register_id WHERE c.${column} = $1`,
    [prefix]
  );
  return found.map((row) => ({ ...mapRegisterCredential(row), orgId: String(row.register_org_id) }));
}

/** Every customer display sharing this pairing-code or token prefix (rows carry their own `orgId`). */
export async function findDisplayCredentialsByPrefix(
  adapter: DatabaseAdapter,
  kind: CredentialKind,
  prefix: string
): Promise<DbRow[]> {
  if (!(adapter instanceof PostgresAdapter)) {
    const found =
      kind === 'pairing'
        ? await adapter.getCustomerDisplaysByPairingPrefix(prefix)
        : await adapter.getCustomerDisplaysByTokenPrefix(prefix);
    return found.map((row) => ({ ...row, orgId: singleOrgOf(row) }));
  }
  const column = kind === 'pairing' ? 'pairing_code_prefix' : 'token_prefix';
  return (await rows(`SELECT * FROM customer_displays WHERE ${column} = $1`, [prefix])).map(mapCustomerDisplay);
}

/** Whether this organization exists: the public webhook route checks it before running anything as that org. */
export async function orgExists(adapter: DatabaseAdapter, orgId: string): Promise<boolean> {
  if (!(adapter instanceof PostgresAdapter)) return orgId === DEFAULT_ORG_ID;
  return (await rows('SELECT 1 FROM organizations WHERE id = $1', [orgId])).length > 0;
}

/** Host check: the org a tenant slug names, or null. Standalone (SQLite) has no slugs to match. */
export async function findOrgIdBySlug(adapter: DatabaseAdapter, slug: string): Promise<string | null> {
  if (!(adapter instanceof PostgresAdapter)) return null;
  const [org] = await rows('SELECT id FROM organizations WHERE slug = $1', [slug]);
  return org ? String(org.id) : null;
}

/**
 * The org an invite token belongs to, by the SHA-256 of the token. Hosted Postgres only: SQLite has one
 * org and issues no invites. Whether it is used or expired is decided by the caller's atomic update.
 */
export async function findInviteByTokenHash(adapter: DatabaseAdapter, tokenHash: string): Promise<{ id: string; orgId: string } | null> {
  if (!(adapter instanceof PostgresAdapter)) return null;
  const [invite] = await rows('SELECT id, org_id FROM user_invites WHERE token_hash = $1', [tokenHash]);
  return invite ? { id: String(invite.id), orgId: orgOf(invite) } : null;
}

/** Every organization, for jobs that sweep each one in turn. */
export async function listOrgIds(adapter: DatabaseAdapter): Promise<string[]> {
  if (!(adapter instanceof PostgresAdapter)) return [DEFAULT_ORG_ID];
  return (await rows('SELECT id FROM organizations ORDER BY created_at, id', [])).map((row) => String(row.id));
}

/**
 * Claims due webhook deliveries across every org, with SKIP LOCKED, and leases them so a second runner
 * skips them. Each comes back with its event's org, and is then delivered in that org.
 */
export async function claimDueDeliveries(adapter: DatabaseAdapter, limit: number): Promise<DueDelivery[]> {
  if (!(adapter instanceof PostgresAdapter)) return adapter.claimDueDeliveries(limit);
  const claimed = await rows(
    `WITH due AS (
       SELECT d.id FROM webhook_deliveries d
       WHERE d.status IN ('pending', 'failed') AND d.next_attempt_at <= NOW()
         -- BYPASSRLS here, so the org match RLS would give is checked by hand: an event is only ever
         -- delivered to its own org's subscription. A mismatched row is never leased.
         AND EXISTS (
           SELECT 1 FROM outbox_events e JOIN webhook_subscriptions s ON s.id = d.subscription_id
           WHERE e.id = d.event_id AND e.org_id = d.org_id AND s.org_id = d.org_id
         )
       ORDER BY d.next_attempt_at LIMIT $1
       FOR UPDATE OF d SKIP LOCKED
     ), leased AS (
       UPDATE webhook_deliveries d SET next_attempt_at = NOW() + INTERVAL '5 minutes'
       FROM due WHERE d.id = due.id
       RETURNING d.id, d.org_id, d.event_id, d.subscription_id, d.attempts
     )
     SELECT l.id, l.event_id, l.attempts, e.event_type, e.org_id, e.payload, e.created_at,
            s.url, s.secret_enc, s.secret_prev_enc, s.secret_prev_expires_at
     FROM leased l
     JOIN outbox_events e ON e.id = l.event_id AND e.org_id = l.org_id
     JOIN webhook_subscriptions s ON s.id = l.subscription_id AND s.org_id = l.org_id`,
    [limit]
  );
  return claimed.map((r) => ({
    id: String(r.id),
    eventId: String(r.event_id),
    eventType: String(r.event_type),
    orgId: orgOf(r),
    payload: r.payload,
    createdAt: new Date(r.created_at as string).getTime(),
    attempts: Number(r.attempts),
    url: String(r.url),
    secretEnc: String(r.secret_enc),
    secretPrevEnc: (r.secret_prev_enc as string | null) ?? null,
    secretPrevExpiresAt: r.secret_prev_expires_at ? new Date(r.secret_prev_expires_at as string).getTime() : null,
  }));
}

/** Tests and shutdown. */
export async function closeSystemPool(): Promise<void> {
  const current = pool;
  pool = null;
  await current?.end();
}

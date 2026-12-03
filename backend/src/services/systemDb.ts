import { Pool } from 'pg';
import type { DatabaseAdapter } from './database';
import {
  PostgresAdapter,
  mapApiKeyForAuth,
  mapCustomerDisplay,
  mapRegisterCredential,
} from '../adapters/db/PostgresAdapter';
import type { DbRow } from '../adapters/db/types';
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

export interface LoginUser {
  id: string;
  orgId: string;
}

/** Login is by email alone, and `users.email` is unique across every org. */
export async function findLoginUser(adapter: DatabaseAdapter, email: string): Promise<LoginUser | null> {
  if (!(adapter instanceof PostgresAdapter)) {
    const user = await adapter.getUserByEmail(email);
    return user ? { id: String(user.id), orgId: singleOrgOf(user) } : null;
  }
  const [user] = await rows('SELECT id, org_id FROM users WHERE email = $1', [email]);
  return user ? { id: String(user.id), orgId: orgOf(user) } : null;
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

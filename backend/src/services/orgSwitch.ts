import db from './database';
import { appPoolConfig, withPool } from './dbPools';
import { runWithOrg } from './orgContext';
import { hashInviteToken, newInviteToken } from './inviteToken';
import { getIdentityAuthState, listMembershipsForIdentity } from './systemDb';
import { checkEntitlement } from './platform/entitlements';
import { tenantOrigin } from './platform/domain';
import logger from '../utils/logger';

/** A hand-off code is a minute's walk from one host to the next, not a session. */
export const HANDOFF_TTL_SECONDS = 60;

/** Every role is `standard` (or there is none): a cashier, who signs in with a PIN at the till, not a password. */
export function isTillOnly(roles: { systemRole?: string }[] | undefined): boolean {
  return !roles || roles.length === 0 || roles.every((role) => role.systemRole === 'standard');
}

type Account = Record<string, unknown>;

/**
 * The row rules shared by sign-in and the portfolio, in the current org: the users row exists, is active, is the
 * one `identityId` is linked to, and is not till-only. Reads only; null means refuse. Run inside `runWithOrg`.
 */
export async function linkedAccount(userId: string, identityId: string, orgId: string): Promise<Account | null> {
  const adapter = db.getAdapter();
  const row = await adapter.getUserById(userId);
  if (!row || row.status !== 'active' || row.identityId !== identityId || String(row.orgId) !== orgId) return null;
  const account = await adapter.getUserByEmail(String(row.email));
  if (!account || String(account.id) !== userId || isTillOnly(account.roles as { systemRole?: string }[])) return null;
  return account;
}

/** `linkedAccount`, plus: the org is entitled. Read-only is a state a person can sign in to; revoked or never subscribed is not. */
async function signInAccount(userId: string, identityId: string, orgId: string): Promise<Account | null> {
  const account = await linkedAccount(userId, identityId, orgId);
  if (!account) return null;
  return (await checkEntitlement(orgId, false)).allow ? account : null;
}

/**
 * Issues a hand-off code for `identityId` to enter `targetOrgId`, and returns the URL on that org's host
 * (the code rides in the fragment, which no server or Referer ever sees). Null when the identity has no
 * active row there or the org would refuse the sign-in: the caller answers both as "no such org".
 */
export async function createHandoff(identityId: string, targetOrgId: string, sessionVersion: number): Promise<string | null> {
  const membership = (await listMembershipsForIdentity(db.getAdapter(), identityId)).find((m) => m.orgId === targetOrgId);
  if (!membership) return null;

  const token = newInviteToken();
  const issued = await runWithOrg(targetOrgId, async () => {
    if (!(await signInAccount(membership.userId, identityId, targetOrgId))) return false;
    await withPool(appPoolConfig(), async (pool) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.org_id', $1, true)", [targetOrgId]);
        // A person's spent and lapsed codes are of no further use; keep the table from growing.
        await client.query('DELETE FROM session_handoffs WHERE user_id = $1 AND (used_at IS NOT NULL OR expires_at < NOW())', [membership.userId]);
        // The database clock, so redemption's `expires_at > NOW()` compares like with like.
        await client.query(
          `INSERT INTO session_handoffs (user_id, identity_id, session_version, token_hash, expires_at)
           VALUES ($1, $2, $3, $4, NOW() + make_interval(secs => $5))`,
          [membership.userId, identityId, sessionVersion, hashInviteToken(token), HANDOFF_TTL_SECONDS]
        );
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    });
    return true;
  });
  return issued ? `${tenantOrigin(membership.slug)}/handoff#token=${token}` : null;
}

export interface RedeemedHandoff {
  account: Account;
  identityId: string;
  sessionVersion: number;
}

/**
 * Spends a hand-off code in its own org, once. The conditional UPDATE is the single-use and expiry guard: of
 * two concurrent redemptions the second finds `used_at` set and matches nothing. Afterwards the row must
 * still be active, still linked to the identity the code was issued for, and sign-in must still be allowed;
 * a code issued just before a removal fails here. Null for any refusal, so the caller answers one way.
 */
export async function redeemHandoff(orgId: string, handoffId: string): Promise<RedeemedHandoff | null> {
  return runWithOrg(orgId, async () => {
    // Before the spend, so a refusal that is not the code's fault does not burn it.
    if (!(await checkEntitlement(orgId, false)).allow) return null;
    const spent = await withPool(appPoolConfig(), async (pool) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.org_id', $1, true)", [orgId]);
        const result = await client.query(
          'UPDATE session_handoffs SET used_at = NOW() WHERE id = $1 AND used_at IS NULL AND expires_at > NOW() RETURNING user_id, identity_id, session_version',
          [handoffId]
        );
        await client.query('COMMIT');
        return result.rows[0] ?? null;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    });
    if (!spent) return null;

    const identityId = String(spent.identity_id);
    const account = await signInAccount(String(spent.user_id), identityId, orgId);
    // A password change, reset or lockout since the code was issued voids it, as it ends the issuing session.
    const state = await getIdentityAuthState(db.getAdapter(), identityId);
    if (!account || !state || state.sessionVersion !== Number(spent.session_version)) {
      logger.warn('A hand-off was refused at redemption');
      return null;
    }
    return { account, identityId, sessionVersion: state.sessionVersion };
  });
}

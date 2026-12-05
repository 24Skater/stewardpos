import bcrypt from 'bcryptjs';
import { appPoolConfig, withPool } from './dbPools';
import db from './database';
import type { LoginIdentity } from '../adapters/db/types';
import {
  ensureIdentityForUser,
  findLoginIdentity,
  identityHasOtherOrgs,
  linkUserToIdentity,
  setIdentityPassword,
} from './systemDb';
import { verifyPasswordLogin } from './passwordLockout';
import { BCRYPT_ROUNDS } from './hashing';
import { runWithOrg } from './orgContext';
import { LOCK_KEY } from './orgProvisioning';
import { findPasswordProblems } from './passwordPolicy';

/** `identity` says which kind of accept it was: a new password, or an existing identity the person signed in to. */
export type AcceptResult =
  | { ok: true; userId: string; identity: 'new' | 'existing' }
  | { ok: false; reason: 'invalid_invite' | 'weak_password' | 'wrong_password' | 'locked'; message: string };

const WRONG_PASSWORD: AcceptResult = { ok: false, reason: 'wrong_password', message: 'That password is not correct.' };

const INVALID: AcceptResult = { ok: false, reason: 'invalid_invite', message: 'This invite link is invalid or has expired' };

type Client = { query: (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };

/** Runs `fn` in a transaction as `orgId` (the app role's row-level security needs the setting). */
async function inOrgTransaction<T>(client: Client, orgId: string, fn: () => Promise<T>): Promise<T> {
  await client.query('BEGIN');
  try {
    await client.query("SELECT set_config('app.org_id', $1, true)", [orgId]);
    const result = await fn();
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}

/** A failure after the invite was spent gives it back, so the person can try the link again. */
const giveBack = (client: Client, orgId: string, inviteId: string) =>
  inOrgTransaction(client, orgId, () => client.query('UPDATE user_invites SET used_at = NULL WHERE id = $1', [inviteId])).catch(() => undefined);

/**
 * Spends the invite under the advisory lock shared with provisioning, so a provisioning replay cannot read
 * the invite as unused, lose the race to this accept, and then issue a fresh live invite to an owner who has
 * just accepted. The conditional UPDATE is the single-use guard: of two concurrent accepts, the second waits
 * on the row lock, finds used_at set and matches nothing. `afterSpend` runs in the same transaction.
 */
async function spendInvite(
  client: Client,
  orgId: string,
  inviteId: string,
  afterSpend?: (userId: string) => Promise<void>
): Promise<string | null> {
  return inOrgTransaction(client, orgId, async () => {
    await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [LOCK_KEY]);
    const spent = await client.query(
      'UPDATE user_invites SET used_at = NOW() WHERE id = $1 AND used_at IS NULL AND expires_at > NOW() RETURNING user_id',
      [inviteId]
    );
    if (spent.rows.length === 0) return null;
    const userId = String(spent.rows[0].user_id);
    await afterSpend?.(userId);
    return userId;
  });
}

/**
 * An invite for an address that already has an identity (a person who works in another org). The person
 * proves it by signing in with their existing password, checked against the identity with its lockout, so a
 * wrong password counts against every org they work in and a locked identity is refused. Only then is the
 * invite spent and the row linked. The password is never replaced here: an invite cannot take over an account.
 */
async function acceptWithExistingIdentity(
  client: Client,
  orgId: string,
  inviteId: string,
  userId: string,
  identity: LoginIdentity,
  password: string
): Promise<AcceptResult> {
  const adapter = db.getAdapter();
  const attempt = await verifyPasswordLogin(adapter, identity, password);
  if (attempt.outcome === 'locked') {
    const minutes = Math.max(1, Math.ceil((attempt.until - Date.now()) / 60_000));
    return { ok: false, reason: 'locked', message: `Too many failed attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.` };
  }
  if (attempt.outcome !== 'ok') return WRONG_PASSWORD;

  if (!(await spendInvite(client, orgId, inviteId))) return INVALID;
  let isLinked = false;
  try {
    isLinked = await linkUserToIdentity(adapter, orgId, userId, identity.id);
  } catch (error) {
    await giveBack(client, orgId, inviteId);
    throw error;
  }
  if (!isLinked) {
    await giveBack(client, orgId, inviteId);
    return INVALID;
  }
  return { ok: true, userId, identity: 'existing' };
}

/**
 * Accepts an invite, as the invite's org. Three cases, by what the invited address already is:
 * - an identity exists and the row is unlinked: the person signs in with it (acceptWithExistingIdentity);
 * - no identity: the person chooses a password, and the identity is created and linked;
 * - the row is already linked (an owner's reissued invite): the new password replaces the old one, unless
 *   that identity also works in another org, which an invite never resets.
 *
 * The person is read first, so the policy check and the bcrypt hash run before the advisory lock is taken
 * (the lock is shared with provisioning and must not be held through a hash). Only a live invite is read,
 * so an expired or spent link cannot be used to guess a password.
 */
export function acceptInvite(orgId: string, inviteId: string, password: string): Promise<AcceptResult> {
  return runWithOrg(orgId, () =>
    withPool(appPoolConfig(), async (pool) => {
      const client = await pool.connect();
      try {
        const [person] = await inOrgTransaction(client, orgId, async () =>
          (
            await client.query(
              `SELECT u.id, u.email, u.name, u.identity_id FROM user_invites i JOIN users u ON u.id = i.user_id
                WHERE i.id = $1 AND i.used_at IS NULL AND i.expires_at > NOW()`,
              [inviteId]
            )
          ).rows
        );
        if (!person) return INVALID;
        const adapter = db.getAdapter();
        if (typeof person.identity_id === 'string') {
          if (await identityHasOtherOrgs(adapter, person.identity_id, orgId)) return INVALID;
        } else {
          const identity = await findLoginIdentity(adapter, String(person.email));
          if (identity) return await acceptWithExistingIdentity(client, orgId, inviteId, String(person.id), identity, password);
        }

        const problems = findPasswordProblems(password, { email: String(person.email), name: String(person.name) });
        if (problems.length > 0) return { ok: false, reason: 'weak_password', message: problems[0] } satisfies AcceptResult;
        const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

        // A new password also clears any lockout the account had collected.
        const userId = await spendInvite(client, orgId, inviteId, (id) =>
          client
            .query(
              `UPDATE users SET password_hash = $1, must_change_password = false, password_failed_count = 0, password_locked_until = NULL
                WHERE id = $2`,
              [passwordHash, id]
            )
            .then(() => undefined)
        );
        if (!userId) return INVALID;

        // Sign-in reads the identity (T-62b), so the password lands there too: it links the row if it is not
        // yet, ends older sessions and clears any lock. If that fails the invite is given back, not lost.
        try {
          const identityId = await ensureIdentityForUser(adapter, userId);
          if (!identityId) throw new Error('The invited address belongs to another sign-in identity');
          await setIdentityPassword(adapter, identityId, passwordHash);
        } catch (error) {
          await giveBack(client, orgId, inviteId);
          throw error;
        }
        return { ok: true, userId, identity: 'new' };
      } finally {
        client.release();
      }
    })
  );
}

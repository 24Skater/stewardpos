import bcrypt from 'bcryptjs';
import { appPoolConfig, withPool } from './dbPools';
import db from './database';
import { ensureIdentityForUser, setIdentityPassword } from './systemDb';
import { BCRYPT_ROUNDS } from './hashing';
import { runWithOrg } from './orgContext';
import { LOCK_KEY } from './orgProvisioning';
import { findPasswordProblems } from './passwordPolicy';

export type AcceptResult = { ok: true } | { ok: false; reason: 'invalid_invite' | 'weak_password'; message: string };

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

/**
 * Spends an invite and sets the password, as the invite's org.
 *
 * The invite's person is read first, so the policy check and the bcrypt hash run before the advisory lock
 * is taken (the lock is shared with provisioning and must not be held through a hash). The second
 * transaction takes that lock, so a provisioning replay cannot read the invite as unused, lose the race to
 * this accept, and then issue a fresh live invite to an owner who has just chosen a password. The
 * conditional UPDATE is the single-use guard: of two concurrent accepts, the second waits on the row lock,
 * finds used_at set and matches nothing.
 */
export function acceptInvite(orgId: string, inviteId: string, password: string): Promise<AcceptResult> {
  return runWithOrg(orgId, () =>
    withPool(appPoolConfig(), async (pool) => {
      const client = await pool.connect();
      try {
        const [person] = await inOrgTransaction(client, orgId, async () =>
          (await client.query('SELECT u.email, u.name FROM user_invites i JOIN users u ON u.id = i.user_id WHERE i.id = $1', [inviteId])).rows
        );
        if (!person) return INVALID;
        const problems = findPasswordProblems(password, { email: String(person.email), name: String(person.name) });
        if (problems.length > 0) return { ok: false, reason: 'weak_password', message: problems[0] } satisfies AcceptResult;
        const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

        let spentUserId = '';
        const spentResult = await inOrgTransaction(client, orgId, async (): Promise<AcceptResult> => {
          await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [LOCK_KEY]);
          const spent = await client.query(
            'UPDATE user_invites SET used_at = NOW() WHERE id = $1 AND used_at IS NULL AND expires_at > NOW() RETURNING user_id',
            [inviteId]
          );
          if (spent.rows.length === 0) return INVALID;
          spentUserId = String(spent.rows[0].user_id);
          // A new password also clears any lockout the account had collected.
          await client.query(
            `UPDATE users SET password_hash = $1, must_change_password = false, password_failed_count = 0, password_locked_until = NULL
              WHERE id = $2`,
            [passwordHash, spent.rows[0].user_id]
          );
          return { ok: true };
        });
        if (!spentResult.ok) return spentResult;

        // Sign-in reads the identity (T-62b), so the password lands there too: it links the row if it is not
        // yet, ends older sessions and clears any lock. If that fails the invite is given back, not lost.
        try {
          const identityId = await ensureIdentityForUser(db.getAdapter(), spentUserId);
          if (!identityId) throw new Error('The invited address belongs to another sign-in identity');
          await setIdentityPassword(db.getAdapter(), identityId, passwordHash);
        } catch (error) {
          await inOrgTransaction(client, orgId, () => client.query('UPDATE user_invites SET used_at = NULL WHERE id = $1', [inviteId])).catch(() => undefined);
          throw error;
        }
        return spentResult;
      } finally {
        client.release();
      }
    })
  );
}

import bcrypt from 'bcryptjs';
import { appPoolConfig, withPool } from './dbPools';
import { BCRYPT_ROUNDS } from './hashing';
import { runWithOrg } from './orgContext';
import { findPasswordProblems } from './passwordPolicy';

export type AcceptResult = { ok: true } | { ok: false; reason: 'invalid_invite' | 'weak_password'; message: string };

const INVALID: AcceptResult = { ok: false, reason: 'invalid_invite', message: 'This invite link is invalid or has expired' };

/**
 * Spends an invite and sets the password in one transaction, as the invite's org. The conditional UPDATE
 * is the single-use guard: of two concurrent accepts, the second waits on the row lock, then finds
 * used_at set and matches nothing. A weak password rolls the spend back, so the person can try again.
 */
export function acceptInvite(orgId: string, inviteId: string, password: string): Promise<AcceptResult> {
  return runWithOrg(orgId, () =>
    withPool(appPoolConfig(), async (pool) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.org_id', $1, true)", [orgId]);
        const spent = await client.query(
          'UPDATE user_invites SET used_at = NOW() WHERE id = $1 AND used_at IS NULL AND expires_at > NOW() RETURNING user_id',
          [inviteId]
        );
        if (spent.rows.length === 0) {
          await client.query('ROLLBACK');
          return INVALID;
        }
        const [user] = (await client.query('SELECT email, name FROM users WHERE id = $1', [spent.rows[0].user_id])).rows;
        const problems = findPasswordProblems(password, { email: String(user?.email), name: String(user?.name) });
        if (!user || problems.length > 0) {
          await client.query('ROLLBACK');
          return user ? { ok: false, reason: 'weak_password', message: problems[0] } satisfies AcceptResult : INVALID;
        }
        await client.query('UPDATE users SET password_hash = $1, must_change_password = false WHERE id = $2', [
          await bcrypt.hash(password, BCRYPT_ROUNDS),
          spent.rows[0].user_id,
        ]);
        await client.query('COMMIT');
        return { ok: true } as const;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    })
  );
}

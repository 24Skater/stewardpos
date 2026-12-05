import type Database from 'better-sqlite3';
import { DEFAULT_ORG_ID } from '../../services/orgContext';
import type { DbRow, IdentityAuthState, LoginIdentity } from './types';

/**
 * The SQLite side of the identity functions in services/systemDb.ts (T-62b). SQLite has one org and no
 * roles, so these run on the adapter's own connection; Postgres reaches the table only as the system role.
 */
export class SqliteIdentities {
  constructor(private readonly db: Database.Database) {}

  findLoginIdentity(email: string): LoginIdentity | null {
    const i = this.db.prepare('SELECT * FROM identities WHERE lower(email) = lower(?)').get(email) as DbRow | undefined;
    if (!i) return null;
    const rows = this.db
      .prepare('SELECT id, org_id, status FROM users WHERE identity_id = ?')
      .all(i.id) as DbRow[];
    const toMembership = (u: DbRow) => ({ orgId: String(u.org_id ?? DEFAULT_ORG_ID), userId: String(u.id) });
    return {
      id: String(i.id),
      email: String(i.email),
      passwordHash: String(i.password_hash),
      passwordFailedCount: Number(i.password_failed_count ?? 0),
      passwordLockedUntil: i.password_locked_until == null ? null : Number(i.password_locked_until),
      mustChangePassword: Number(i.must_change_password ?? 0) === 1,
      sessionVersion: Number(i.session_version ?? 0),
      memberships: rows.filter((u) => u.status === 'active').map(toMembership),
      inactiveMemberships: rows.filter((u) => u.status !== 'active').map(toMembership),
    };
  }

  /** A lock (lockedUntil set) also ends the identity's sessions. */
  recordPasswordFailure(identityId: string, failedCount: number, lockedUntil: number | null): void {
    this.db
      .prepare(
        'UPDATE identities SET password_failed_count = ?, password_locked_until = ?, session_version = session_version + ? WHERE id = ?'
      )
      .run(failedCount, lockedUntil, lockedUntil == null ? 0 : 1, identityId);
  }

  clearPasswordFailures(identityId: string): void {
    this.db
      .prepare('UPDATE identities SET password_failed_count = 0, password_locked_until = NULL WHERE id = ?')
      .run(identityId);
  }

  /** A new password clears the lockout and the forced change, and ends every older session. */
  setPassword(identityId: string, passwordHash: string): void {
    this.db
      .prepare(
        `UPDATE identities SET password_hash = ?, password_failed_count = 0, password_locked_until = NULL,
           must_change_password = 0, session_version = session_version + 1 WHERE id = ?`
      )
      .run(passwordHash, identityId);
  }

  authState(identityId: string): IdentityAuthState | null {
    const row = this.db
      .prepare('SELECT session_version, must_change_password FROM identities WHERE id = ?')
      .get(identityId) as DbRow | undefined;
    return row
      ? { sessionVersion: Number(row.session_version), mustChangePassword: Number(row.must_change_password) === 1 }
      : null;
  }

  lockouts(identityIds: string[]): Map<string, number | null> {
    const found = new Map<string, number | null>();
    for (const id of identityIds) {
      const row = this.db.prepare('SELECT password_locked_until FROM identities WHERE id = ?').get(id) as DbRow | undefined;
      if (row) found.set(id, row.password_locked_until == null ? null : Number(row.password_locked_until));
    }
    return found;
  }

  /** See `ensureIdentityForUser` in systemDb. */
  ensureForUser(userId: string): string | null {
    return this.db.transaction((): string | null => {
      const u = this.db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as DbRow | undefined;
      if (!u) throw new Error('No such user to link');
      if (u.identity_id) return String(u.identity_id);
      const taken = this.db.prepare('SELECT id FROM identities WHERE lower(email) = lower(?)').get(u.email) as DbRow | undefined;
      if (taken && this.db.prepare('SELECT 1 FROM users WHERE identity_id = ?').get(taken.id)) return null;
      const values = [u.email, u.password_hash, u.password_failed_count ?? 0, u.password_locked_until ?? null, u.must_change_password ?? 0];
      let identityId: string;
      if (taken) {
        identityId = String(taken.id);
        this.db
          .prepare(
            `UPDATE identities SET email = ?, password_hash = ?, password_failed_count = ?, password_locked_until = ?,
               must_change_password = ?, session_version = session_version + 1 WHERE id = ?`
          )
          .run(...values, identityId);
      } else {
        identityId = String(
          (
            this.db
              .prepare(
                `INSERT INTO identities (email, password_hash, password_failed_count, password_locked_until, must_change_password)
                 VALUES (?, ?, ?, ?, ?) RETURNING id`
              )
              .get(...values) as DbRow
          ).id
        );
      }
      this.db.prepare('UPDATE users SET identity_id = ? WHERE id = ?').run(identityId, userId);
      return identityId;
    })();
  }

  /** See `linkUserToIdentity` in systemDb. */
  linkUser(userId: string, identityId: string): boolean {
    try {
      return (
        this.db
          .prepare(
            `UPDATE users SET identity_id = ?, email = (SELECT email FROM identities WHERE id = ?)
              WHERE id = ? AND identity_id IS NULL
                AND lower(email) = (SELECT lower(email) FROM identities WHERE id = ?)`
          )
          .run(identityId, identityId, userId, identityId).changes > 0
      );
    } catch (error) {
      if ((error as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') return false;
      throw error;
    }
  }
}

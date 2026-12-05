import type Database from 'better-sqlite3';
import { appPoolConfig, systemPoolConfig, withPool } from './dbPools';
import { currentOrgId } from './orgContext';

export interface SetupState {
  isInitialized: boolean;
  hasAdminUser: boolean;
}

const USERS_TABLE_EXISTS =
  "SELECT EXISTS (SELECT FROM information_schema.tables WHERE table_name = 'users' AND table_schema IN ('public', current_schema()))";

const ADMIN_COUNT = `SELECT COUNT(*) as count
       FROM users u
       JOIN user_roles ur ON u.id = ur.user_id
       JOIN roles r ON ur.role_id = r.id
       WHERE r.system_role = 'admin'`;

/**
 * Has this Postgres instance been provisioned? Read as the SYSTEM role (BYPASSRLS), so the answer is
 * "is there an admin in any organisation", which the app role could not promise once row-level
 * security is forced on. Fails closed: with no system credentials, or on any error, this throws and
 * the setup guard answers 503. A first run is only ever "the users table does not exist".
 */
export function readPostgresSetupState(): Promise<SetupState> {
  return withPool(systemPoolConfig(), async (pool) => {
    const tables = await pool.query(USERS_TABLE_EXISTS);
    if (!tables.rows[0].exists) return { isInitialized: false, hasAdminUser: false };

    const admins = await pool.query(ADMIN_COUNT);
    return { isInitialized: true, hasAdminUser: parseInt(admins.rows[0].count, 10) > 0 };
  });
}

/** SQLite equivalent. No error handling on purpose: any failure propagates, so the guard fails closed. */
export function readSqliteSetupState(sqliteDb: Database.Database): SetupState {
  const table = sqliteDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='users'").get();
  if (!table) return { isInitialized: false, hasAdminUser: false };

  const result = sqliteDb.prepare(ADMIN_COUNT).get() as { count?: number } | undefined;
  return { isInitialized: true, hasAdminUser: (result?.count ?? 0) > 0 };
}

export type FirstAdminResult = 'created' | 'duplicate-email' | 'already-set-up';

export interface FirstAdminInput {
  email: string;
  name: string;
  passwordHash: string;
  adminPermissions: object;
}

/** Arbitrary constant; every first-admin creation takes this lock, so concurrent setups serialise. */
const SETUP_LOCK_KEY = 4_740_001;

/**
 * Setup wizard: the founding administrator and, if needed, the admin role.
 *
 * The guard that runs before this is a read, so two simultaneous requests can both pass it. Here they
 * queue on an advisory lock and the second one re-checks, as the system role so it sees every
 * organisation, and is refused once the first has committed.
 */
export function createFirstAdmin(input: FirstAdminInput): Promise<FirstAdminResult> {
  return withPool(appPoolConfig(), async (pool) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Its own pool, so it sets the org itself, as the adapter's wrapper would: the caller's (setup's).
      await client.query("SELECT set_config('app.org_id', $1, true)", [currentOrgId()]);
      await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [SETUP_LOCK_KEY]);

      const { hasAdminUser } = await readPostgresSetupState();
      if (hasAdminUser) {
        await client.query('ROLLBACK');
        return 'already-set-up';
      }

      const role = await client.query("SELECT id FROM roles WHERE system_role = 'admin'");
      let roleId: string;
      if (role.rows.length === 0) {
        const created = await client.query(
          'INSERT INTO roles (name, system_role, permissions) VALUES ($1, $2, $3) RETURNING id',
          ['Administrator', 'admin', JSON.stringify(input.adminPermissions)]
        );
        roleId = created.rows[0].id;
      } else {
        roleId = role.rows[0].id;
      }

      // Never overwrite an existing account's credentials: this is reached from an unauthenticated
      // route, so an upsert would let a caller reset any user's password by claiming their email.
      const user = await client.query(
        `INSERT INTO users (email, password_hash, name, status) VALUES ($1, $2, $3, 'active')
         ON CONFLICT (org_id, lower(email)) DO NOTHING RETURNING id`,
        [input.email, input.passwordHash, input.name]
      );
      if (user.rows.length === 0) {
        await client.query('ROLLBACK');
        return 'duplicate-email';
      }

      await client.query('INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [
        user.rows[0].id,
        roleId,
      ]);
      await client.query('COMMIT');
      return 'created';
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  });
}

/** SQLite: BEGIN IMMEDIATE takes the write lock up front, so the re-check cannot race another writer. */
export function createFirstAdminSqlite(sqliteDb: Database.Database, input: FirstAdminInput): FirstAdminResult {
  sqliteDb.exec('BEGIN IMMEDIATE');
  try {
    if (readSqliteSetupState(sqliteDb).hasAdminUser) {
      sqliteDb.exec('ROLLBACK');
      return 'already-set-up';
    }

    // Get or create admin role
    let role = sqliteDb.prepare('SELECT id FROM roles WHERE system_role = ?').get('admin') as { id: string } | undefined;
    if (!role) {
      role = sqliteDb
        .prepare('INSERT INTO roles (name, system_role, permissions) VALUES (?, ?, ?) RETURNING id')
        .get('Administrator', 'admin', JSON.stringify(input.adminPermissions)) as { id: string };
    }

    // Never upsert credentials from an unauthenticated route (see the Postgres version).
    const user = sqliteDb
      .prepare(
        `INSERT INTO users (email, password_hash, name, status) VALUES (?, ?, ?, ?)
         ON CONFLICT DO NOTHING RETURNING id`
      )
      .get(input.email, input.passwordHash, input.name, 'active') as { id: string } | undefined;
    if (!user) {
      sqliteDb.exec('ROLLBACK');
      return 'duplicate-email';
    }

    // Assign admin role (ids are TEXT hex, not rowids)
    sqliteDb.prepare('INSERT OR IGNORE INTO user_roles (user_id, role_id) VALUES (?, ?)').run(user.id, role.id);
    sqliteDb.exec('COMMIT');
    return 'created';
  } catch (error) {
    try {
      sqliteDb.exec('ROLLBACK');
    } catch {
      // Already rolled back above, or the transaction never began.
    }
    throw error;
  }
}

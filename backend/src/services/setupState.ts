import { Pool } from 'pg';
import config from '../config';

export interface SetupState {
  isInitialized: boolean;
  hasAdminUser: boolean;
}

/** A short-lived pool as the APP role: setup runs rarely, and the app role has all the DML it needs. */
async function withAppPool<T>(fn: (pool: Pool) => Promise<T>): Promise<T> {
  const { host, port, name, user, password } = config.database;
  const pool = new Pool({ host, port, database: name, user, password });
  try {
    return await fn(pool);
  } finally {
    await pool.end();
  }
}

/**
 * Has this Postgres instance been provisioned? Read as the app role, so the running server needs no
 * owner credentials to answer it.
 *
 * Fails closed. Only "Postgres is not configured at all" or a successful "no users table" counts as a
 * first run; any error on a configured install propagates, so the guard that protects an unauthenticated
 * route cannot be opened by taking the database down.
 */
export async function readPostgresSetupState(): Promise<SetupState> {
  if (!config.database.host) return { isInitialized: false, hasAdminUser: false };

  return withAppPool(async (pool) => {
    const tables = await pool.query(
      "SELECT EXISTS (SELECT FROM information_schema.tables WHERE table_name = 'users')"
    );
    if (!tables.rows[0].exists) return { isInitialized: false, hasAdminUser: false };

    const admins = await pool.query(
      `SELECT COUNT(*) as count
       FROM users u
       JOIN user_roles ur ON u.id = ur.user_id
       JOIN roles r ON ur.role_id = r.id
       WHERE r.system_role = 'admin'`
    );
    return { isInitialized: true, hasAdminUser: parseInt(admins.rows[0].count, 10) > 0 };
  });
}

export type FirstAdminResult = 'created' | 'duplicate-email';

/** Setup wizard: the founding administrator and, if needed, the admin role. */
export function createFirstAdmin(input: {
  email: string;
  name: string;
  passwordHash: string;
  adminPermissions: object;
}): Promise<FirstAdminResult> {
  return withAppPool(async (pool) => {
    const role = await pool.query("SELECT id FROM roles WHERE system_role = 'admin'");
    let roleId: string;
    if (role.rows.length === 0) {
      const created = await pool.query(
        'INSERT INTO roles (name, system_role, permissions) VALUES ($1, $2, $3) RETURNING id',
        ['Administrator', 'admin', JSON.stringify(input.adminPermissions)]
      );
      roleId = created.rows[0].id;
    } else {
      roleId = role.rows[0].id;
    }

    // Never overwrite an existing account's credentials: this is reached from an unauthenticated
    // route, so an upsert would let a caller reset any user's password by claiming their email.
    const user = await pool.query(
      `INSERT INTO users (email, password_hash, name, status) VALUES ($1, $2, $3, 'active')
       ON CONFLICT (email) DO NOTHING RETURNING id`,
      [input.email, input.passwordHash, input.name]
    );
    if (user.rows.length === 0) return 'duplicate-email';

    await pool.query('INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [
      user.rows[0].id,
      roleId,
    ]);
    return 'created';
  });
}

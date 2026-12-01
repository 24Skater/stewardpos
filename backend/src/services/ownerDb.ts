import { Pool, type PoolConfig } from 'pg';
import config from '../config';

/**
 * Everything here runs as the database OWNER, never the app role: schema changes, TRUNCATE, and the
 * first-run checks that must work before the app role exists. Callers go through these functions
 * rather than reaching into an adapter's pool.
 */
export function ownerPoolConfig(): PoolConfig {
  const { host, port, name, ownerUser, ownerPassword } = config.database;
  if (!ownerUser) {
    throw new Error('DB_OWNER_USER (and DB_OWNER_PASSWORD) must be set for this operation.');
  }
  return { host, port, database: name, user: ownerUser, password: ownerPassword };
}

/** A short-lived pool: these paths are rare (setup, demo reset), so there is nothing to keep warm. */
async function withOwnerPool<T>(fn: (pool: Pool) => Promise<T>): Promise<T> {
  const pool = new Pool(ownerPoolConfig());
  try {
    return await fn(pool);
  } finally {
    await pool.end();
  }
}

export function usersTableExists(): Promise<boolean> {
  return withOwnerPool(async (pool) => {
    const result = await pool.query("SELECT EXISTS (SELECT FROM information_schema.tables WHERE table_name = 'users')");
    return Boolean(result.rows[0].exists);
  });
}

export function countAdmins(): Promise<number> {
  return withOwnerPool(async (pool) => {
    const result = await pool.query(
      `SELECT COUNT(*) as count
       FROM users u
       JOIN user_roles ur ON u.id = ur.user_id
       JOIN roles r ON ur.role_id = r.id
       WHERE r.system_role = 'admin'`
    );
    return parseInt(result.rows[0].count, 10);
  });
}

/** Demo reset: empties transactional data and every account except the demo admin. */
export function resetDemoData(): Promise<void> {
  return withOwnerPool(async (pool) => {
    // Invoices first: TRUNCATE orders CASCADE would otherwise empty invoice_payments alone and leave
    // invoices claiming payments they no longer have.
    await pool.query('TRUNCATE TABLE time_entry_edits, time_breaks, time_entries CASCADE');
    await pool.query('TRUNCATE TABLE invoice_payments, invoice_lines, invoices, invoice_counters CASCADE');
    await pool.query('TRUNCATE TABLE purchase_order_lines, purchase_orders, vendors, po_counters CASCADE');
    // Cards go with the orders: a card left without its ledger would read as a zero balance.
    await pool.query('TRUNCATE TABLE gift_card_ledger, gift_cards CASCADE');
    // Points are earned on orders, so they go too: a balance with no history would be unexplainable.
    await pool.query('TRUNCATE TABLE loyalty_transactions, customer_loyalty CASCADE');
    await pool.query('TRUNCATE TABLE order_items CASCADE');
    await pool.query('TRUNCATE TABLE orders CASCADE');
    await pool.query('TRUNCATE TABLE product_variants CASCADE');
    await pool.query('TRUNCATE TABLE products CASCADE');
    await pool.query('TRUNCATE TABLE user_roles CASCADE');
    // Keep users and roles, but reset their associations
    await pool.query('DELETE FROM users WHERE email != $1', ['admin@demo.local']);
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
  return withOwnerPool(async (pool) => {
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

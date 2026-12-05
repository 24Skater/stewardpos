import { Pool, type PoolConfig } from 'pg';
import config from '../config';

/**
 * Everything here runs as the database OWNER, never the app role: migrations, the seeder and TRUNCATE.
 * The running server does not hold owner credentials unless the demo opts in (see docker-entrypoint.sh),
 * so each caller fails with a clear message rather than quietly using the app role.
 */
export function ownerPoolConfig(): PoolConfig {
  const { host, port, name, ownerUser, ownerPassword } = config.database;
  if (!ownerUser) {
    throw new Error(
      'This operation needs the database owner (DB_OWNER_USER and DB_OWNER_PASSWORD), and this server was ' +
        'started without them. Run it from the migrator or seeder, or for the demo reset set ' +
        'DEMO_KEEP_OWNER_CREDENTIALS=true.'
    );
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


/** Demo reset: empties transactional data and every account except the demo admin. */
export function resetDemoData(): Promise<void> {
  return withOwnerPool(async (pool) => {
    // Invoices first: TRUNCATE orders CASCADE would otherwise empty invoice_payments alone and leave
    // invoices claiming payments they no longer have.
    await pool.query('TRUNCATE TABLE time_entry_edits, time_breaks, time_entries CASCADE');
    await pool.query('TRUNCATE TABLE membership_credit_ledger, membership_benefit_usage, subscription_renewals, subscriptions, membership_plans CASCADE');
    await pool.query('TRUNCATE TABLE invoice_payments, invoice_lines, invoices, invoice_counters CASCADE');
    await pool.query('TRUNCATE TABLE purchase_order_lines, purchase_orders, vendors, po_counters CASCADE');
    // Cards go with the orders: a card left without its ledger would read as a zero balance.
    await pool.query('TRUNCATE TABLE gift_card_ledger, gift_cards CASCADE');
    // Points are earned on orders, so they go too: a balance with no history would be unexplainable.
    await pool.query('TRUNCATE TABLE loyalty_transactions, customer_loyalty CASCADE');
    // Paired displays and the sale they were showing belong to the data being wiped.
    await pool.query('TRUNCATE TABLE display_states, customer_displays CASCADE');
    await pool.query('TRUNCATE TABLE order_items CASCADE');
    await pool.query('TRUNCATE TABLE orders CASCADE');
    await pool.query('TRUNCATE TABLE product_variants CASCADE');
    await pool.query('TRUNCATE TABLE products CASCADE');
    await pool.query('TRUNCATE TABLE user_roles CASCADE');
    // Keep users and roles, but reset their associations
    await pool.query('DELETE FROM users WHERE email != $1', ['admin@demo.local']);
  });
}

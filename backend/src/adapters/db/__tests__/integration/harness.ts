import { Pool } from 'pg';
import { PostgresAdapter } from '../../PostgresAdapter';
import { DEFAULT_ORG_ID, runWithOrg } from '../../../../services/orgContext';

/**
 * Every adapter call made by a test runs as the default org, the way a request runs as its own: the
 * adapter refuses a statement with no org context. The real adapter is still `instanceof` itself.
 */
function inDefaultOrg(adapter: PostgresAdapter): PostgresAdapter {
  return new Proxy(adapter, {
    get(target, prop, receiver) {
      const value: unknown = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => runWithOrg(DEFAULT_ORG_ID, () => value.apply(target, args));
    },
  });
}

/**
 * Integration-test harness: a real Postgres, real SQL, no mocks.
 *
 * The adapters were the least-covered code in the repository — roughly 7,900
 * lines of SQL at 0.17% — because every route test mocks the adapter. A mocked
 * adapter proves the route calls it; it proves nothing about the query, which
 * is where transactions, COALESCE semantics, conditional updates, and join
 * shapes actually live. Those are the parts that were verified by hand against
 * a live database and so were not verified repeatably at all.
 *
 * CI already provisions a migrated `stewardpos_test` Postgres for the backend
 * job and, until now, never used it for anything.
 */

/**
 * Refuse to run against anything that is not obviously a test database.
 *
 * These tests write and delete real rows. Pointed at a development database by
 * a stale `.env` — which is the ordinary accident, since the backend reads the
 * same variables — they would quietly mutate real data. The name check is crude
 * on purpose: it cannot be satisfied by accident, only deliberately.
 */
function assertTestDatabase(name: string | undefined): asserts name is string {
  if (!name) {
    throw new Error(
      'DB_NAME is not set. Integration tests need a Postgres; see the note in harness.ts.'
    );
  }
  if (!/test/i.test(name)) {
    throw new Error(
      `Refusing to run integration tests against "${name}": the database name must contain ` +
        '"test". These tests write and delete rows, and pointing them at a real database ' +
        'would mutate it.'
    );
  }
}

export interface Harness {
  adapter: PostgresAdapter;
  /**
   * Direct SQL, for arranging state the adapter has no method to create. Runs as the database OWNER:
   * the adapter itself connects as the unprivileged app role, so arranging through its pool would hide
   * a missing grant and could not TRUNCATE or alter anything.
   */
  query: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  close: () => Promise<void>;
}

/**
 * Connect, or fail loudly.
 *
 * Deliberately not `describe.skip` when no database is reachable: a suite that
 * silently skips reports green having tested nothing, which is exactly the
 * failure mode that let the adapters go uncovered while CI looked healthy.
 */
export async function connect(): Promise<Harness> {
  const name = process.env.DB_NAME;
  assertTestDatabase(name);

  const connection = {
    host: process.env.DB_HOST ?? 'localhost',
    port: Number(process.env.DB_PORT ?? 5432),
    database: name,
  };
  // The adapter is the system under test, so it gets exactly the privileges production gives it.
  const adapter = new PostgresAdapter({
    ...connection,
    user: process.env.DB_USER ?? 'stewardpos_app',
    password: process.env.DB_PASSWORD ?? 'stewardpos_app',
  });
  const pool = new Pool({
    ...connection,
    user: process.env.DB_OWNER_USER ?? 'postgres',
    password: process.env.DB_OWNER_PASSWORD ?? 'postgres',
  });

  // Arrange SQL names no org_id, and an insert with no org context is an error (migration 056), so the
  // owner session acts as the default org, as the adapter proxy does. Session-wide (is_local = false).
  pool.on('connect', (client) => {
    void client.query("SELECT set_config('app.org_id', $1, false)", [DEFAULT_ORG_ID]);
  });

  // Fail here rather than inside the first test, so an unreachable database
  // reads as "no database" rather than as a broken query.
  await pool.query('SELECT 1');
  await adapter.testConnection();

  return {
    adapter: inDefaultOrg(adapter),
    query: (text, params) => pool.query(text, params),
    close: async () => {
      await Promise.all([pool.end(), adapter.close()]);
    },
  };
}

/** Distinct per test run, so parallel files and reruns cannot collide. */
export const tag = (): string => `it-${Math.random().toString(36).slice(2, 10)}`;

/**
 * Remove everything a run created, matched on its tag.
 *
 * Ordered by dependency, and never a TRUNCATE: these tests share a database
 * with whatever else the suite is doing, and with a developer's own data if
 * they pointed a local test database at the same server.
 */
export async function cleanup(h: Harness, mark: string): Promise<void> {
  // `orders` carries no free-text column to tag, so orders are found through
  // the tagged products they contain rather than marked directly.
  const orders = `SELECT DISTINCT oi.order_id FROM order_items oi
                  JOIN products p ON p.id = oi.product_id WHERE p.description = $1`;
  await h.query(`DELETE FROM payments WHERE order_id IN (${orders})`, [mark]);
  await h.query(`DELETE FROM order_items WHERE order_id IN (${orders})`, [mark]);
  await h.query('DELETE FROM product_variants WHERE product_id IN (SELECT id FROM products WHERE description = $1)', [mark]);
  await h.query('DELETE FROM products WHERE description = $1', [mark]);
  await h.query('DELETE FROM categories WHERE name LIKE $1', [`${mark}%`]);
}

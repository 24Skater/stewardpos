import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { PostgresAdapter } from '../../PostgresAdapter';
import { findApiKeyByPrefix, closeSystemPool } from '../../../../services/systemDb';
import { DEFAULT_ORG_ID, runWithOrg } from '../../../../services/orgContext';
import { tag } from './harness';

/**
 * What migration 056 gives a second org: defaults from the request's org, keys that are unique per
 * org rather than per database, a settings row of its own, and API keys that resolve to their org.
 */
const ORG_B = '00000000-0000-0000-0000-0000000000b3';
const mark = tag();

const connection = {
  host: process.env.DB_HOST ?? 'localhost',
  port: Number(process.env.DB_PORT ?? 5432),
  database: process.env.DB_NAME,
};
let owner: Pool;
let adapter: PostgresAdapter;

/** Run owner SQL as `orgId`, the way the pool wrapper does: one transaction with app.org_id set. */
async function asOrg<T>(orgId: string, sql: string, params: unknown[] = []): Promise<T[]> {
  const client = await owner.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.org_id', $1, true)", [orgId]);
    const { rows } = await client.query(sql, params);
    await client.query('COMMIT');
    return rows as T[];
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

beforeAll(async () => {
  owner = new Pool({
    ...connection,
    user: process.env.DB_OWNER_USER ?? 'postgres',
    password: process.env.DB_OWNER_PASSWORD ?? 'postgres',
  });
  adapter = new PostgresAdapter({
    ...connection,
    user: process.env.DB_USER ?? 'stewardpos_app',
    password: process.env.DB_PASSWORD ?? 'stewardpos_app',
  });
  await owner.query(
    `INSERT INTO organizations (id, name, slug) VALUES ($1, 'Org B', $2) ON CONFLICT (id) DO NOTHING`,
    [ORG_B, `${mark}-b`]
  );
}, 30_000);

afterAll(async () => {
  await owner.query('DELETE FROM api_keys WHERE name LIKE $1', [`${mark}%`]);
  await owner.query('DELETE FROM users WHERE email LIKE $1', [`${mark}%`]);
  await owner.query('DELETE FROM gift_cards WHERE org_id = $1', [ORG_B]);
  await owner.query('DELETE FROM categories WHERE name LIKE $1', [`${mark}%`]);
  await owner.query('DELETE FROM promo_codes WHERE code LIKE $1', [`${mark}%`]);
  await owner.query('DELETE FROM store_credits WHERE code LIKE $1', [`${mark}%`]);
  await owner.query('DELETE FROM roles WHERE name LIKE $1', [`${mark}%`]);
  await owner.query('DELETE FROM discount_types WHERE code LIKE $1', [`${mark}%`]);
  await owner.query('DELETE FROM returns WHERE return_number LIKE $1', [`${mark}%`]);
  await owner.query('DELETE FROM orders WHERE org_id = $1', [ORG_B]);
  await owner.query('DELETE FROM settings WHERE org_id = $1', [ORG_B]);
  await owner.query('DELETE FROM organizations WHERE id = $1', [ORG_B]);
  await closeSystemPool();
  await Promise.all([owner.end(), adapter.close()]);
});

describe('org_id default', () => {
  it('rejects an insert made outside any org context', async () => {
    const client = await owner.connect();
    try {
      await client.query('RESET app.org_id');
      await expect(client.query('INSERT INTO categories (name) VALUES ($1)', [`${mark}-none`])).rejects.toThrow();
    } finally {
      client.release();
    }
  });

  it('files an insert under the org of its transaction', async () => {
    const [row] = await asOrg<{ org_id: string }>(ORG_B, 'INSERT INTO categories (name) VALUES ($1) RETURNING org_id', [`${mark}-ctx`]);
    expect(row.org_id).toBe(ORG_B);
  });

  it('refuses an adapter call that carries no org', async () => {
    await expect(adapter.getSettings()).rejects.toThrow();
  });
});

describe('per-org uniques', () => {
  it('lets two orgs share a category name and blocks a duplicate within one', async () => {
    const name = `${mark}-shared`;
    await asOrg(DEFAULT_ORG_ID, 'INSERT INTO categories (name) VALUES ($1)', [name]);
    await asOrg(ORG_B, 'INSERT INTO categories (name) VALUES ($1)', [name]);
    await expect(asOrg(ORG_B, 'INSERT INTO categories (name) VALUES ($1)', [name])).rejects.toThrow(/unique|duplicate/i);
  });

  it('lets two orgs share a gift card code hash and blocks a duplicate within one', async () => {
    const hash = `${mark}-hash`;
    const insert = 'INSERT INTO gift_cards (code_hash, last4) VALUES ($1, $2)';
    await asOrg(DEFAULT_ORG_ID, insert, [hash, '0001']);
    await asOrg(ORG_B, insert, [hash, '0001']);
    await expect(asOrg(ORG_B, insert, [hash, '0001'])).rejects.toThrow(/unique|duplicate/i);
    await owner.query('DELETE FROM gift_cards WHERE code_hash = $1', [hash]);
  });
});

describe('per-org uniques on every changed key', () => {
  const cases: Array<[string, string, (v: string) => unknown[]]> = [
    ['promo_codes', "INSERT INTO promo_codes (code, name, discount_type, discount_value_scaled, starts_at) VALUES ($1, $1, 'percentage', 10, NOW())", (v) => [v]],
    ['store_credits', 'INSERT INTO store_credits (code, original_amount_cents, remaining_amount_cents) VALUES ($1, 1, 1)', (v) => [v]],
    ['roles', "INSERT INTO roles (name, permissions) VALUES ($1, '{}')", (v) => [v]],
    ['discount_types', "INSERT INTO discount_types (name, code, discount_type, discount_value_scaled) VALUES ($1, $1, 'percentage', 10)", (v) => [v]],
  ];

  for (const [table, sql, args] of cases) {
    it(`${table}: shared across orgs, refused within one`, async () => {
      const value = `${mark}-${table}`.slice(0, 40);
      await asOrg(DEFAULT_ORG_ID, sql, args(value));
      await asOrg(ORG_B, sql, args(value));
      await expect(asOrg(ORG_B, sql, args(value))).rejects.toThrow(/unique|duplicate/i);
    });
  }

  it('returns.return_number: shared across orgs, refused within one', async () => {
    const number = `${mark}-R`;
    for (const org of [DEFAULT_ORG_ID, ORG_B]) {
      const [order] = await asOrg<{ id: string }>(
        org, "INSERT INTO orders (subtotal_cents, total_cents, payment_method) VALUES (1, 1, 'cash') RETURNING id");
      const insert = 'INSERT INTO returns (original_order_id, return_number) VALUES ($1, $2)';
      await asOrg(org, insert, [order.id, number]);
      if (org === ORG_B) await expect(asOrg(org, insert, [order.id, number])).rejects.toThrow(/unique|duplicate/i);
    }
  });
});

describe('settings', () => {
  it('gives each org its own row', async () => {
    await runWithOrg(DEFAULT_ORG_ID, () => adapter.updateSettings({ storeName: `${mark} A` }));
    await runWithOrg(ORG_B, () => adapter.updateSettings({ storeName: `${mark} B` }));

    expect(await runWithOrg(DEFAULT_ORG_ID, () => adapter.getSettings())).toMatchObject({ storeName: `${mark} A` });
    expect(await runWithOrg(ORG_B, () => adapter.getSettings())).toMatchObject({ storeName: `${mark} B` });
    const { rows } = await owner.query('SELECT count(*)::int AS n FROM settings WHERE org_id = ANY($1)', [[DEFAULT_ORG_ID, ORG_B]]);
    expect(rows[0].n).toBe(2);
  });
});

describe('settings on a fresh org', () => {
  it('an upsert after the first insert updates that row instead of adding one', async () => {
    await owner.query('DELETE FROM settings WHERE org_id = $1', [ORG_B]);
    // The seeder's insert, which names no id.
    const [first] = await asOrg<{ id: number }>(
      ORG_B, "INSERT INTO settings (store_name) VALUES ('seeded') ON CONFLICT (org_id) DO NOTHING RETURNING id");
    await runWithOrg(ORG_B, () => adapter.updateSettings({ storeName: `${mark} updated` }));

    const { rows } = await owner.query('SELECT id, store_name FROM settings WHERE org_id = $1', [ORG_B]);
    expect(rows).toEqual([{ id: first.id, store_name: `${mark} updated` }]);
  });
});

describe('api keys', () => {
  it('resolve to the org of the user that created them', async () => {
    const [user] = await owner.query(
      `INSERT INTO users (email, password_hash, name, org_id) VALUES ($1, 'x', 'B', $2) RETURNING id`,
      [`${mark}-key@example.com`, ORG_B]
    ).then((r) => r.rows);
    const prefix = `${mark}`.slice(0, 12);
    await asOrg(ORG_B, 'INSERT INTO api_keys (name, key_prefix, key_hash, created_by) VALUES ($1, $2, $3, $4)', [
      `${mark}-key`, prefix, 'hash', user.id,
    ]);

    const found = await findApiKeyByPrefix(adapter, prefix);
    expect(found?.orgId).toBe(ORG_B);
  });
});

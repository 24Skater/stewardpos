import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { connect, tag, type Harness } from './harness';
import { orgScopedPool, type OrgScopedPool } from '../../orgScopedPool';
import { appPoolConfig } from '../../../../services/dbPools';
import { runWithOrg } from '../../../../services/orgContext';
import { closeSystemPool, findApiKeyByPrefix, findLoginUser, listOrgIds } from '../../../../services/systemDb';

/**
 * T-50: Postgres, not the application, keeps one org's rows from another. Everything here runs as the
 * app role through the same pool wrapper the adapter uses, so a passing test is the production path.
 */
const ORG_A = '00000000-0000-4000-8000-0000000050a1';
const ORG_B = '00000000-0000-4000-8000-0000000050b2';
const ORGS = [ORG_A, ORG_B] as const;
const mark = tag();

let h: Harness;
let appPool: Pool;
let app: OrgScopedPool;

const as = (orgId: string, sql: string, params: unknown[] = []) => runWithOrg(orgId, () => app.query(sql, params));

/** Each org's rows, keyed by table: the same names, codes and numbers in both. */
const ids: Record<string, Record<string, string>> = { [ORG_A]: {}, [ORG_B]: {} };

/** Table -> the column that identifies the arranged row (display_states is keyed by its register). */
const KEY: Record<string, string> = {
  users: 'id', products: 'id', customers: 'id', orders: 'id', gift_cards: 'id', api_keys: 'id',
  locations: 'id', registers: 'id', invoices: 'id', payment_attempts: 'id', customer_displays: 'id',
  display_states: 'register_id', settings: 'id',
};

async function arrange(orgId: string, n: number): Promise<void> {
  const row = async (table: string, sql: string, params: unknown[] = []) => {
    const { rows } = await as(orgId, sql, params);
    ids[orgId][table] = String(rows[0][KEY[table]]);
  };
  const id = ids[orgId];
  // No statement names org_id: the default reads it from the request's org (migration 056).
  await row('users', "INSERT INTO users (email, password_hash, name, status) VALUES ($1, 'x', 'Same', 'active') RETURNING id", [`${mark}-${n}@example.com`]);
  await row('products', "INSERT INTO products (name, base_price_cents, category, description) VALUES ('Same', 100, 'c', $1) RETURNING id", [mark]);
  await row('customers', "INSERT INTO customers (name) VALUES ('Same') RETURNING id");
  await row('orders', "INSERT INTO orders (subtotal_cents, total_cents, payment_method) VALUES (100, 100, 'cash') RETURNING id");
  await row('gift_cards', "INSERT INTO gift_cards (code_hash, last4) VALUES (repeat('a', 64), '1234') RETURNING id");
  await row('api_keys', "INSERT INTO api_keys (key_hash, name, key_prefix) VALUES ('h', $1, $2) RETURNING id", [mark, `${mark}${n}`]);
  await row('locations', "INSERT INTO locations (name, slug) VALUES ('Same', $1) RETURNING id", [mark]);
  await row('registers', "INSERT INTO registers (location_id, name, register_number, display_code) VALUES ($1, 'Same', 1, 'SAME') RETURNING id", [id.locations]);
  await row('invoices', 'INSERT INTO invoices (number, issue_date, due_date, subtotal_cents, tax_cents, total_cents) VALUES (1, CURRENT_DATE, CURRENT_DATE, 100, 0, 100) RETURNING id');
  await row('payment_attempts', "INSERT INTO payment_attempts (amount_cents, provider, register_id) VALUES (100, 'stripe', $1) RETURNING id", [id.registers]);
  await row('customer_displays', "INSERT INTO customer_displays (register_id, pairing_expires_at, pairing_code_hash, pairing_code_prefix) VALUES ($1, NOW(), 'h', 'p') RETURNING id", [id.registers]);
  await row('display_states', "INSERT INTO display_states (register_id, snapshot, updated_at) VALUES ($1, '{}', 0) RETURNING register_id", [id.registers]);
  await row('settings', "INSERT INTO settings (store_name) VALUES ('Same') RETURNING id");
}

beforeAll(async () => {
  h = await connect();
  appPool = new Pool({ ...appPoolConfig(), max: 1 });
  app = orgScopedPool(appPool);
  for (const [i, orgId] of ORGS.entries()) {
    await h.query('INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $2) ON CONFLICT (id) DO NOTHING', [orgId, `${mark}-${i}`]);
    await arrange(orgId, i);
  }
}, 30_000);

afterAll(async () => {
  // The owner here is a superuser (CI and every compose file), which RLS never binds.
  for (const table of ['display_states', 'customer_displays', 'payment_attempts', 'registers', 'locations', 'invoices',
    'api_keys', 'gift_cards', 'orders', 'customers', 'products', 'settings', 'users']) {
    await h.query(`DELETE FROM ${table} WHERE org_id = ANY($1)`, [ORGS]);
  }
  await h.query('DELETE FROM organizations WHERE id = ANY($1)', [ORGS]);
  await closeSystemPool();
  await Promise.all([h.close(), appPool.end()]);
});

const SETTING = "SELECT pg_backend_pid() AS pid, current_setting('app.org_id', true) AS org";

describe('a pooled connection', () => {
  it('carries nothing from org A to org B: same backend, empty setting between, none of A\'s rows', async () => {
    const customer = ids[ORG_A].customers;
    const read = () => app.query(`${SETTING}, (SELECT count(*)::int FROM customers WHERE id = $1) AS seen`, [customer]);

    const a = (await runWithOrg(ORG_A, read)).rows[0];
    const between = (await appPool.query(`${SETTING}, (SELECT count(*)::int FROM customers) AS seen`)).rows[0];
    const b = (await runWithOrg(ORG_B, read)).rows[0];

    expect(new Set([a.pid, between.pid, b.pid]).size).toBe(1);
    expect(a).toMatchObject({ org: ORG_A, seen: 1 });
    expect(between.org || null).toBeNull();
    expect(between.seen).toBe(0);
    expect(b).toMatchObject({ org: ORG_B, seen: 0 });
  });

  it('shows the app role nothing on a fresh connection with app.org_id never set', async () => {
    const fresh = new Pool({ ...appPoolConfig(), max: 1 });
    try {
      const { rows } = await fresh.query(
        "SELECT current_setting('app.org_id', true) AS org, (SELECT count(*)::int FROM users) AS users, (SELECT count(*)::int FROM organizations) AS orgs"
      );
      expect(rows[0]).toEqual({ org: null, users: 0, orgs: 0 });
    } finally {
      await fresh.end();
    }
  });
});

describe('two orgs with the same data', () => {
  it.each(Object.keys(KEY))('%s: each org sees its own row and never the other\'s', async (table) => {
    for (const [mine, theirs] of [[ORG_A, ORG_B], [ORG_B, ORG_A]]) {
      const own = await as(mine, `SELECT org_id FROM ${table} WHERE ${KEY[table]} = $1`, [ids[mine][table]]);
      const other = await as(mine, `SELECT 1 FROM ${table} WHERE ${KEY[table]} = $1`, [ids[theirs][table]]);
      const anyOther = await as(mine, `SELECT 1 FROM ${table} WHERE org_id <> $1`, [mine]);

      expect(own.rows).toEqual([{ org_id: mine }]);
      expect(other.rows).toEqual([]);
      expect(anyOther.rows).toEqual([]);
    }
  });

  it.each(Object.keys(KEY))('%s: an UPDATE or DELETE aimed at the other org changes nothing', async (table) => {
    const target = ids[ORG_B][table];
    const update = await as(ORG_A, `UPDATE ${table} SET org_id = org_id WHERE ${KEY[table]} = $1`, [target]);
    const remove = await as(ORG_A, `DELETE FROM ${table} WHERE ${KEY[table]} = $1`, [target]);

    expect(update.rowCount).toBe(0);
    expect(remove.rowCount).toBe(0);
    expect((await as(ORG_B, `SELECT 1 FROM ${table} WHERE ${KEY[table]} = $1`, [target])).rows).toHaveLength(1);
  });

  it('rejects an INSERT that names the other org', async () => {
    await expect(as(ORG_A, "INSERT INTO customers (name, org_id) VALUES ('Forged', $1)", [ORG_B])).rejects.toThrow(
      /row-level security/
    );
    await expect(
      as(ORG_A, "INSERT INTO products (name, base_price_cents, category, description, org_id) VALUES ('Forged', 1, 'c', $1, $2)", [mark, ORG_B])
    ).rejects.toThrow(/row-level security/);
  });

  it('rejects an UPDATE that moves an own row into the other org', async () => {
    await expect(as(ORG_A, 'UPDATE customers SET org_id = $1 WHERE id = $2', [ORG_B, ids[ORG_A].customers])).rejects.toThrow(
      /row-level security/
    );
  });

  it('refuses loyalty points for the other org\'s customer instead of opening an account for it', async () => {
    // Foreign key checks bypass RLS, so the insert alone would accept org B's customer id.
    await as(ORG_A, "INSERT INTO loyalty_programs (name, is_active) VALUES ($1, true)", [mark]);
    try {
      const adapter = h.as(ORG_A);
      await expect(
        adapter.applyLoyaltyPoints({ customerId: ids[ORG_B].customers, type: 'adjust', points: 5 })
      ).rejects.toThrow(/Customer/);
      await expect(
        adapter.applyLoyaltyPoints({ customerId: ids[ORG_A].customers, type: 'adjust', points: 5 })
      ).resolves.toMatchObject({ points: 5 });
    } finally {
      await h.query('DELETE FROM loyalty_transactions WHERE org_id = ANY($1)', [ORGS]);
      await h.query('DELETE FROM customer_loyalty WHERE org_id = ANY($1)', [ORGS]);
      await h.query('DELETE FROM loyalty_programs WHERE org_id = ANY($1)', [ORGS]);
    }
  });

  it('shows each org only its own organizations row', async () => {
    for (const orgId of ORGS) {
      expect((await as(orgId, 'SELECT id FROM organizations')).rows).toEqual([{ id: orgId }]);
    }
  });
});

describe('the system path', () => {
  it('finds users and API keys in either org, each with its own org', async () => {
    for (const [i, orgId] of ORGS.entries()) {
      expect(await findLoginUser(h.adapter, `${mark}-${i}@example.com`)).toEqual({ id: ids[orgId].users, orgId });
      expect(await findApiKeyByPrefix(h.adapter, `${mark}${i}`)).toMatchObject({ orgId });
    }
    expect(await listOrgIds(h.adapter)).toEqual(expect.arrayContaining([...ORGS]));
  });
});

interface Policy {
  name: string;
  cmd: string;
  permissive: string;
  roles: string[];
  qual: string | null;
  with_check: string | null;
}

interface TableFacts {
  name: string;
  has_org_id: boolean;
  rls: boolean;
  forced: boolean;
  policies: Policy[];
  org_index: boolean;
}

/** Exactly the one policy 057 creates, as pg_policies stores it (read from a live database). */
const onlyTenantPolicy = (key: 'org_id' | 'id'): Policy[] => {
  const expression = `(${key} = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)`;
  return [{ name: 'tenant_isolation', cmd: 'ALL', permissive: 'PERMISSIVE', roles: ['public'], qual: expression, with_check: expression }];
};

describe('the catalogue', () => {
  let tables: TableFacts[];

  beforeAll(async () => {
    tables = (
      await h.query(
        `SELECT c.relname AS name,
                EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped) AS has_org_id,
                c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
                COALESCE((SELECT json_agg(json_build_object('name', p.policyname, 'cmd', p.cmd, 'permissive', p.permissive,
                                                           'roles', p.roles, 'qual', p.qual, 'with_check', p.with_check)
                                          ORDER BY p.policyname)
                            FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname), '[]') AS policies,
                EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
                         WHERE i.indrelid = c.oid AND a.attname = 'org_id') AS org_index
           FROM pg_class c
          WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
          ORDER BY 1`
      )
    ).rows as unknown as TableFacts[];
  });

  it('forces RLS, with only the tenant policy and an org_id-leading index, on every table with org_id', () => {
    const tenant = tables.filter((t) => t.has_org_id);
    expect(tenant.length).toBeGreaterThan(70);
    for (const t of tenant) {
      // Permissive policies OR together: a second one, or a looser expression, would open every org.
      expect({ name: t.name, rls: t.rls, forced: t.forced, org_index: t.org_index, policies: t.policies }).toEqual({
        name: t.name, rls: true, forced: true, org_index: true, policies: onlyTenantPolicy('org_id'),
      });
    }
  });

  it('lists every table without org_id explicitly: organizations keyed by id, identities and schema_migrations with no policy', () => {
    // A new table without org_id fails here: add org_id (STANDARDS rule 5) or justify it on this list.
    // identities (T-62) is global by design: one sign-in per person; only the system role may reach it,
    // which dbRoles.integration.test.ts proves.
    const ALLOWLIST = ['identities', 'organizations', 'schema_migrations'];
    expect(tables.filter((t) => !t.has_org_id).map((t) => t.name)).toEqual(ALLOWLIST);
    expect(tables.find((t) => t.name === 'identities')?.policies).toEqual([]);

    expect(tables.find((t) => t.name === 'organizations')).toMatchObject({ rls: true, forced: true, policies: onlyTenantPolicy('id') });
    expect(tables.find((t) => t.name === 'schema_migrations')?.policies).toEqual([]);
  });
});

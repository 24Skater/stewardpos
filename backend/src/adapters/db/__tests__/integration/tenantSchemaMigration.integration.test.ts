import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import { Client } from 'pg';

/**
 * Migration 056 run on a database that holds data from the migration before it (055).
 *
 * A scratch database is built up to 055, seeded with two orgs, and only then migrated, so every
 * backfill is checked against rows that really predate the `org_id` column. The shared test database
 * cannot do this: it is already past 056.
 */
const MIGRATIONS = path.resolve(__dirname, '../../../../../migrations/postgres');
const ORG_A = '00000000-0000-0000-0000-000000000001';
const ORG_B = '00000000-0000-0000-0000-0000000000b2';

const connection = {
  host: process.env.DB_HOST ?? 'localhost',
  port: Number(process.env.DB_PORT ?? 5432),
  user: process.env.DB_OWNER_USER ?? 'postgres',
  password: process.env.DB_OWNER_PASSWORD ?? 'postgres',
};
const scratchName = `stewardpos_test_mig_${Math.random().toString(36).slice(2, 10)}`;

let admin: Client;
let db: Client;

const migrationFiles = () => fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort();

async function apply(files: string[]): Promise<void> {
  for (const file of files) await db.query(fs.readFileSync(path.join(MIGRATIONS, file), 'utf8'));
}

async function id(sql: string, params: unknown[] = []): Promise<string> {
  return String((await db.query(sql, params)).rows[0].id);
}

async function orgOf(table: string, where: string, params: unknown[]): Promise<string> {
  const { rows } = await db.query(`SELECT org_id FROM ${table} WHERE ${where}`, params);
  expect(rows, `${table} row not found`).toHaveLength(1);
  return String(rows[0].org_id);
}

// Ids of rows whose org the backfill must work out from a parent.
const seeded: Record<string, string> = {};

beforeAll(async () => {
  admin = new Client({ ...connection, database: 'postgres' });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${scratchName}`);
  db = new Client({ ...connection, database: scratchName });
  await db.connect();

  const files = migrationFiles();
  const last = files.findIndex((f) => f.startsWith('056_'));
  expect(last, '056 must exist').toBeGreaterThan(0);
  await apply(files.slice(0, last));

  // Before 056 these tables have no org_id, so everything below is seeded the way an upgrade finds it.
  await db.query(`INSERT INTO organizations (id, name, slug) VALUES ($1, 'B', 'org-b')`, [ORG_B]);
  const userA = await id(`INSERT INTO users (email, password_hash, name) VALUES ('a@x.test', 'x', 'A') RETURNING id`);
  const userB = await id(`INSERT INTO users (email, password_hash, name, org_id) VALUES ('b@x.test', 'x', 'B', $1) RETURNING id`, [ORG_B]);
  const roleB = await id(`INSERT INTO roles (name, permissions, org_id) VALUES ('rb', '{}', $1) RETURNING id`, [ORG_B]);
  const customerB = await id(`INSERT INTO customers (name, org_id) VALUES ('cb', $1) RETURNING id`, [ORG_B]);
  const orderB = await id(`INSERT INTO orders (subtotal_cents, total_cents, payment_method, org_id) VALUES (100, 100, 'cash', $1) RETURNING id`, [ORG_B]);
  const returnB = await id(
    `INSERT INTO returns (original_order_id, return_number, org_id) VALUES ($1, 'R-B', $2) RETURNING id`, [orderB, ORG_B]);
  const locationB = await id(`INSERT INTO locations (org_id, name, slug) VALUES ($1, 'L', 'l') RETURNING id`, [ORG_B]);
  const registerB = await id(
    `INSERT INTO registers (org_id, location_id, name, register_number, display_code) VALUES ($1, $2, 'R1', 1, 'AAAA') RETURNING id`,
    [ORG_B, locationB]);
  const classB = await id(`INSERT INTO tax_classes (name, kind, org_id) VALUES ('c', 'taxable', $1) RETURNING id`, [ORG_B]);
  const jurisdiction = await id(`INSERT INTO tax_jurisdictions (name, org_id) VALUES ('j', $1) RETURNING id`, [ORG_B]);
  const rateB = await id(
    `INSERT INTO tax_rates (jurisdiction_id, name, rate_bps, org_id) VALUES ($1, 'r', 500, $2) RETURNING id`, [jurisdiction, ORG_B]);
  await db.query(`INSERT INTO settings (id, store_name) VALUES (1, 'old')`);
  const programId = await id(`INSERT INTO loyalty_programs (name) VALUES ('p') RETURNING id`);

  await db.query(`INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)`, [userB, roleB]);
  await db.query(`INSERT INTO tax_class_rates (class_id, rate_id) VALUES ($1, $2)`, [classB, rateB]);
  seeded.keyB = await id(`INSERT INTO api_keys (name, key_prefix, key_hash, created_by) VALUES ('kb', 'pb', 'h', $1) RETURNING id`, [userB]);
  seeded.keyA = await id(`INSERT INTO api_keys (name, key_prefix, key_hash, created_by) VALUES ('ka', 'pa', 'h', $1) RETURNING id`, [userA]);
  seeded.keyOrphan = await id(`INSERT INTO api_keys (name, key_prefix, key_hash) VALUES ('ko', 'po', 'h') RETURNING id`);
  seeded.loyaltyB = await id(
    `INSERT INTO customer_loyalty (customer_id, program_id) VALUES ($1, $2) RETURNING id`, [customerB, programId]);
  seeded.loyaltyTxB = await id(
    `INSERT INTO loyalty_transactions (customer_loyalty_id, transaction_type, points) VALUES ($1, 'earn', 5) RETURNING id`, [seeded.loyaltyB]);
  seeded.refundB = await id(
    `INSERT INTO refund_transactions (return_id, transaction_type, amount_cents, payment_method) VALUES ($1, 'refund', 100, 'cash') RETURNING id`, [returnB]);
  seeded.receiptB = await id(
    `INSERT INTO receipt_emails (order_id, recipient_email, receipt_type) VALUES ($1, 'x@x.test', 'order') RETURNING id`, [orderB]);
  seeded.usageB = await id(
    `INSERT INTO discount_usage (order_id, discount_source, discount_amount_cents) VALUES ($1, 'manual', 5) RETURNING id`, [orderB]);
  seeded.employeeB = await id(`INSERT INTO employee_discounts (user_id) VALUES ($1) RETURNING id`, [userB]);
  seeded.credentialB = await id(
    `INSERT INTO register_credentials (register_id, pairing_code_prefix, pairing_code_hash, pairing_expires_at)
     VALUES ($1, 'pp', 'h', NOW()) RETURNING id`, [registerB]);
  seeded.shiftB = await id(`INSERT INTO register_shifts (register_id, user_id) VALUES ($1, $2) RETURNING id`, [registerB, userB]);
  seeded.overrideB = await id(
    `INSERT INTO register_overrides (register_id, approver_user_id, action, grant_prefix, grant_hash, expires_at)
     VALUES ($1, $2, 'void', 'gp', 'h', NOW()) RETURNING id`, [registerB, userB]);
  seeded.terminalB = await id(
    `INSERT INTO terminal_transactions (created_at, amount, charge_id, status, order_id) VALUES (1, 1, 'ch', 'ok', $1) RETURNING id`, [orderB]);
  seeded.archivedOrderB = await id(`INSERT INTO archived_orders (id, created_by) VALUES (gen_random_uuid(), $1) RETURNING id`, [userB]);
  seeded.archivedQuoteB = await id(`INSERT INTO archived_quotes (id, customer_id) VALUES (gen_random_uuid(), $1) RETURNING id`, [customerB]);
  seeded.archivedCustomerB = await id(`INSERT INTO archived_customers (id, name, archived_by) VALUES (gen_random_uuid(), 'n', $1) RETURNING id`, [userB]);
  seeded.attemptB = await id(
    `INSERT INTO payment_attempts (org_id, register_id, amount_cents, provider) VALUES (NULL, $1, 100, 'stripe') RETURNING id`, [registerB]);
  seeded.attemptOrphan = await id(`INSERT INTO payment_attempts (amount_cents, provider) VALUES (100, 'stripe') RETURNING id`);
  // Second-parent fallbacks: the first parent is absent, so the next one decides.
  const quoteB = await id(`INSERT INTO quotes (subtotal_cents, total_cents, org_id) VALUES (1, 1, $1) RETURNING id`, [ORG_B]);
  seeded.usageViaQuote = await id(
    `INSERT INTO discount_usage (quote_id, discount_source, discount_amount_cents) VALUES ($1, 'manual', 5) RETURNING id`, [quoteB]);
  seeded.refundViaOrder = await id(
    `INSERT INTO refund_transactions (order_id, transaction_type, amount_cents, payment_method) VALUES ($1, 'refund', 1, 'cash') RETURNING id`, [orderB]);
  seeded.receiptViaReturn = await id(
    `INSERT INTO receipt_emails (return_id, recipient_email, receipt_type) VALUES ($1, 'y@x.test', 'return') RETURNING id`, [returnB]);
  // Created by an org A user for an org B customer: the user wins, as the backfill is written.
  seeded.archivedMixed = await id(
    `INSERT INTO archived_orders (id, created_by, customer_id) VALUES (gen_random_uuid(), $1, $2) RETURNING id`, [userA, customerB]);
  await db.query(`INSERT INTO webhook_events (id, type) VALUES ('evt_1', 'charge.succeeded')`);

  await apply(files.slice(last, last + 1));
}, 120_000);

afterAll(async () => {
  await db?.end();
  await admin?.query(`DROP DATABASE IF EXISTS ${scratchName}`);
  await admin?.end();
});

describe('migration 056 backfill', () => {
  it('takes the org from the parent row', async () => {
    const byParent: Array<[string, string]> = [
      ['api_keys', seeded.keyB],
      ['customer_loyalty', seeded.loyaltyB],
      ['loyalty_transactions', seeded.loyaltyTxB],
      ['refund_transactions', seeded.refundB],
      ['receipt_emails', seeded.receiptB],
      ['discount_usage', seeded.usageB],
      ['employee_discounts', seeded.employeeB],
      ['register_credentials', seeded.credentialB],
      ['register_shifts', seeded.shiftB],
      ['register_overrides', seeded.overrideB],
      ['terminal_transactions', seeded.terminalB],
      ['archived_orders', seeded.archivedOrderB],
      ['archived_quotes', seeded.archivedQuoteB],
      ['archived_customers', seeded.archivedCustomerB],
      ['payment_attempts', seeded.attemptB],
    ];
    for (const [table, rowId] of byParent) {
      expect(await orgOf(table, 'id = $1', [rowId]), table).toBe(ORG_B);
    }
  });

  it('falls back to the next parent when the first is absent', async () => {
    expect(await orgOf('discount_usage', 'id = $1', [seeded.usageViaQuote])).toBe(ORG_B);
    expect(await orgOf('refund_transactions', 'id = $1', [seeded.refundViaOrder])).toBe(ORG_B);
    expect(await orgOf('receipt_emails', 'id = $1', [seeded.receiptViaReturn])).toBe(ORG_B);
  });

  it('prefers the creating user over the customer when they are in different orgs', async () => {
    expect(await orgOf('archived_orders', 'id = $1', [seeded.archivedMixed])).toBe(ORG_A);
  });

  it('takes the org from the parent for tables keyed by their parents', async () => {
    expect(await orgOf('user_roles', `user_id = (SELECT id FROM users WHERE email = 'b@x.test')`, [])).toBe(ORG_B);
    expect(await orgOf('tax_class_rates', 'true', [])).toBe(ORG_B);
  });

  it('keeps the default org for rows whose parent is the default org, or that have none', async () => {
    expect(await orgOf('api_keys', 'id = $1', [seeded.keyA])).toBe(ORG_A);
    expect(await orgOf('api_keys', 'id = $1', [seeded.keyOrphan])).toBe(ORG_A);
    expect(await orgOf('payment_attempts', 'id = $1', [seeded.attemptOrphan])).toBe(ORG_A);
    expect(await orgOf('loyalty_programs', 'true', [])).toBe(ORG_A);
    expect(await orgOf('webhook_events', "id = 'evt_1'", [])).toBe(ORG_A);
  });

  it('leaves org_id NOT NULL with the request-org default on every tenant table', async () => {
    const { rows } = await db.query(
      `SELECT c.table_name, c.is_nullable, c.column_default
         FROM information_schema.columns c JOIN information_schema.tables t
           ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
        WHERE c.table_schema = 'public' AND c.column_name = 'org_id'`
    );
    expect(rows.length).toBeGreaterThanOrEqual(70);
    for (const row of rows) {
      expect(row.is_nullable, String(row.table_name)).toBe('NO');
      expect(String(row.column_default), String(row.table_name)).toBe("(current_setting('app.org_id'::text))::uuid");
    }
  });

  it('leaves only organizations and schema_migrations without an org_id', async () => {
    const { rows } = await db.query(
      `SELECT table_name FROM information_schema.tables t
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
          AND NOT EXISTS (SELECT 1 FROM information_schema.columns c
                           WHERE c.table_schema = 'public' AND c.table_name = t.table_name AND c.column_name = 'org_id')
        ORDER BY 1`
    );
    expect(rows.map((r) => r.table_name)).toEqual(['organizations', 'schema_migrations']);
  });

  it('rejects an insert made with no org context', async () => {
    await expect(db.query(`INSERT INTO customers (name) VALUES ('no context')`)).rejects.toThrow(/app\.org_id/);
  });

  it('keeps the existing settings row as id 1 and lets a second org add its own', async () => {
    // The default org's row is the old singleton (id 1); a new org's row takes the next id.
    await db.query(`INSERT INTO settings (store_name, org_id) VALUES ('B', $1)`, [ORG_B]);
    const { rows } = await db.query('SELECT id, org_id FROM settings ORDER BY id');
    expect(rows).toEqual([
      { id: 1, org_id: ORG_A },
      { id: 2, org_id: ORG_B },
    ]);
  });
});

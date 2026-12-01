import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';

/**
 * Two setup requests that both pass the (read-only) guard must not both create an administrator.
 * Runs against its own scratch database, because it provisions one.
 */
const { default: config } = await import('../../../../config');
const { DEFAULT_ORG_ID, runWithOrg } = await import('../../../../services/orgContext');

const original = { ...config.database };
const scratch = `stewardpos_test_race_${Math.random().toString(36).slice(2, 8)}`;

let admin: Pool;
let db: Pool;
const closables: Array<{ close?: () => Promise<void>; end?: () => Promise<void> }> = [];

const ownerConnection = (database: string) =>
  new Pool({
    host: process.env.DB_HOST ?? 'localhost',
    port: Number(process.env.DB_PORT ?? 5432),
    database,
    user: process.env.DB_OWNER_USER ?? 'postgres',
    password: process.env.DB_OWNER_PASSWORD ?? 'postgres',
  });

const input = (n: number) => ({
  email: `founder${n}@example.com`,
  name: `Founder ${n}`,
  passwordHash: '$2b$10$abcdefghijklmnopqrstuuabcdefghijklmnopqrstuuabcdefghi',
  adminPermissions: { orders: { read: true, write: true, delete: true } },
});

beforeAll(async () => {
  if (!/test/i.test(String(process.env.DB_NAME))) {
    throw new Error('Refusing to provision: DB_NAME must contain "test".');
  }
  admin = ownerConnection('postgres');
  await admin.query(`CREATE DATABASE ${scratch}`);

  config.database.adapter = 'postgres';
  config.database.name = scratch;
  config.database.host = process.env.DB_HOST ?? 'localhost';
  config.database.port = Number(process.env.DB_PORT ?? 5432);
  config.database.user = process.env.DB_USER ?? 'stewardpos_app';
  config.database.password = process.env.DB_PASSWORD ?? 'stewardpos_app';
  config.database.ownerUser = process.env.DB_OWNER_USER ?? 'postgres';
  config.database.ownerPassword = process.env.DB_OWNER_PASSWORD ?? 'postgres';
  config.database.systemUser = process.env.DB_SYSTEM_USER ?? 'stewardpos_system';
  config.database.systemPassword = process.env.DB_SYSTEM_PASSWORD ?? 'stewardpos_system';

  const { Migrator } = await import('../../../../services/migrator');
  const migrator = new Migrator();
  closables.push(migrator);
  await migrator.runMigrations();

  db = ownerConnection(scratch);
  closables.push(db);
}, 120_000);

afterAll(async () => {
  await Promise.allSettled(closables.map((c) => (c.close ? c.close() : c.end?.())));
  Object.assign(config.database, original);
  if (admin) {
    await admin.query(`DROP DATABASE IF EXISTS ${scratch}`);
    await admin.end();
  }
});

describe('createFirstAdmin under concurrency', () => {
  it('creates exactly one administrator when several requests race', async () => {
    const { createFirstAdmin } = await import('../../../../services/setupState');

    const results = await Promise.all([1, 2, 3, 4].map((n) => runWithOrg(DEFAULT_ORG_ID, () => createFirstAdmin(input(n)))));

    expect(results.filter((r) => r === 'created')).toHaveLength(1);
    expect(results.filter((r) => r === 'already-set-up')).toHaveLength(3);
    const { rows } = await db.query(
      `SELECT COUNT(*)::int AS n FROM users u JOIN user_roles ur ON ur.user_id = u.id
       JOIN roles r ON r.id = ur.role_id WHERE r.system_role = 'admin'`
    );
    expect(rows[0].n).toBe(1);
  });

  it('refuses afterwards too, and reads state as the system role', async () => {
    const { createFirstAdmin, readPostgresSetupState } = await import('../../../../services/setupState');

    expect(await runWithOrg(DEFAULT_ORG_ID, () => createFirstAdmin(input(9)))).toBe('already-set-up');
    expect(await readPostgresSetupState()).toEqual({ isInitialized: true, hasAdminUser: true });
  });
});

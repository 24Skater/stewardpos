import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { connect, type Harness } from './harness';
import config from '../../../../config';
import { Migrator } from '../../../../services/migrator';

/**
 * The owner / app / system split (T-47). The whole suite already runs as the app role, which proves it
 * has the DML it needs; this file proves the other half: what it must NOT be able to do, and that
 * creating the roles is repeatable.
 */
let h: Harness;
let app: Pool;

const appUser = process.env.DB_USER ?? 'stewardpos_app';
const systemUser = process.env.DB_SYSTEM_USER ?? 'stewardpos_system';

beforeAll(async () => {
  h = await connect();
  app = new Pool({
    host: process.env.DB_HOST ?? 'localhost',
    port: Number(process.env.DB_PORT ?? 5432),
    database: process.env.DB_NAME,
    user: appUser,
    password: process.env.DB_PASSWORD ?? 'stewardpos_app',
  });
}, 30_000);

afterAll(async () => {
  await app?.end();
  await h?.close();
});

async function roleFlags(name: string) {
  const { rows } = await h.query(
    'SELECT rolcanlogin, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = $1',
    [name]
  );
  return rows[0];
}

describe('database roles', () => {
  it('app can log in, is not a superuser, and cannot bypass row-level security', async () => {
    expect(await roleFlags(appUser)).toMatchObject({
      rolcanlogin: true,
      rolsuper: false,
      rolbypassrls: false,
      rolcreatedb: false,
      rolcreaterole: false,
    });
  });

  it('system can log in and bypasses row-level security, but is not a superuser', async () => {
    expect(await roleFlags(systemUser)).toMatchObject({ rolcanlogin: true, rolsuper: false, rolbypassrls: true });
  });

  it('the migrator creates the roles idempotently: a second and third run change nothing', async () => {
    const before = await h.query('SELECT COUNT(*)::int AS n FROM pg_roles');
    for (let run = 0; run < 2; run++) {
      const migrator = new Migrator();
      try {
        await migrator.runMigrations();
      } finally {
        await migrator.close();
      }
    }
    const after = await h.query('SELECT COUNT(*)::int AS n FROM pg_roles');

    expect(after.rows[0].n).toBe(before.rows[0].n);
    // The password still works after being re-applied.
    await expect(app.query('SELECT 1')).resolves.toBeTruthy();
  }, 60_000);

  it('the app role owns nothing', async () => {
    const { rows } = await h.query(
      `SELECT count(*)::int AS n FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner
       WHERE r.rolname = $1 AND c.relnamespace = 'public'::regnamespace`,
      [appUser]
    );

    expect(rows[0].n).toBe(0);
  });

  it('covers a table created after the roles, through default privileges', async () => {
    await h.query('CREATE TABLE IF NOT EXISTS t47_probe (id int)');
    try {
      await expect(app.query('INSERT INTO t47_probe VALUES (1)')).resolves.toBeTruthy();
    } finally {
      await h.query('DROP TABLE t47_probe');
    }
  });
});

describe('what the app role cannot do', () => {
  it('cannot CREATE TABLE', async () => {
    await expect(app.query('CREATE TABLE t47_nope (id int)')).rejects.toThrow(/permission denied/);
  });

  it('cannot TRUNCATE', async () => {
    await expect(app.query('TRUNCATE TABLE products')).rejects.toThrow(/permission denied/);
  });

  it('cannot ALTER a table', async () => {
    await expect(app.query('ALTER TABLE products ADD COLUMN t47_nope int')).rejects.toThrow(/must be owner/);
  });

  it('cannot create a role', async () => {
    await expect(app.query('CREATE ROLE t47_nope')).rejects.toThrow(/permission denied/);
  });
});

describe('the configured roles', () => {
  it('differ, so the app never runs as the owner', () => {
    expect(config.database.ownerUser).toBeTruthy();
    expect(config.database.ownerUser).not.toBe(config.database.user);
  });
});

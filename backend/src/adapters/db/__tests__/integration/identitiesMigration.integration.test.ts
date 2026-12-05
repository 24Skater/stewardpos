import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import { Client } from 'pg';

/**
 * Migration 069 (T-62a) run on a database that holds users from the migration before it (068), in two
 * orgs. A scratch database, as in tenantSchemaMigration: the shared test database is already past 069.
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
const scratchName = `stewardpos_test_ident_${Math.random().toString(36).slice(2, 10)}`;

let admin: Client;
let db: Client;

const files = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort();
const index069 = files.findIndex((f) => f.startsWith('069_'));
const apply = async (list: string[]) => {
  for (const file of list) await db.query(fs.readFileSync(path.join(MIGRATIONS, file), 'utf8'));
};
const LOCKED = '2030-01-02 03:04:05';

beforeAll(async () => {
  admin = new Client({ ...connection, database: 'postgres' });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${scratchName}`);
  db = new Client({ ...connection, database: scratchName });
  await db.connect();

  expect(index069, '069 must exist').toBeGreaterThan(0);
  await apply(files.slice(0, index069));

  await db.query(`INSERT INTO organizations (id, name, slug) VALUES ($1, 'B', 'org-b') ON CONFLICT DO NOTHING`, [ORG_B]);
  await db.query(
    `INSERT INTO users (org_id, email, password_hash, name, password_failed_count, password_locked_until, must_change_password)
     VALUES ($1, 'a@x.test', 'hash-a', 'A', 0, NULL, false),
            ($2, 'b@x.test', 'hash-b', 'B', 4, $3, true)`,
    [ORG_A, ORG_B, LOCKED]
  );
}, 120_000);

afterAll(async () => {
  await db?.end();
  await admin?.query(`DROP DATABASE IF EXISTS ${scratchName}`);
  await admin?.end();
});

describe('migration 069 identities', () => {
  it('stops on emails that differ only by case, naming them, and changes nothing', async () => {
    await db.query(`INSERT INTO users (org_id, email, password_hash, name) VALUES ($1, 'A@x.test', 'h', 'A2')`, [ORG_B]);
    try {
      await expect(apply([files[index069]])).rejects.toThrow(/differ only by case: (A@x\.test, a@x\.test|a@x\.test, A@x\.test)\./); // order follows the collation
      expect((await db.query(`SELECT to_regclass('public.identities') AS t`)).rows[0].t).toBeNull();
    } finally {
      await db.query(`DELETE FROM users WHERE email = 'A@x.test'`);
    }
  });

  it('gives every user its own identity carrying the password, lockout and forced-change state', async () => {
    await apply([files[index069]]);

    const { rows } = await db.query(
      `SELECT u.org_id, u.email, i.email AS identity_email, i.password_hash, i.password_failed_count,
              to_char(i.password_locked_until, 'YYYY-MM-DD HH24:MI:SS') AS locked, i.must_change_password, i.session_version
         FROM users u JOIN identities i ON i.id = u.identity_id ORDER BY u.email`
    );
    expect(rows).toEqual([
      { org_id: ORG_A, email: 'a@x.test', identity_email: 'a@x.test', password_hash: 'hash-a', password_failed_count: 0,
        locked: null, must_change_password: false, session_version: 0 },
      { org_id: ORG_B, email: 'b@x.test', identity_email: 'b@x.test', password_hash: 'hash-b', password_failed_count: 4,
        locked: LOCKED, must_change_password: true, session_version: 0 },
    ]);
    expect((await db.query('SELECT count(*)::int AS n FROM identities')).rows[0].n).toBe(2);
    expect((await db.query('SELECT count(*)::int AS n FROM users WHERE identity_id IS NULL')).rows[0].n).toBe(0);
  });

  it('keeps one identity per org and one email per identity, ignoring case', async () => {
    const identity = (await db.query(`SELECT identity_id FROM users WHERE email = 'a@x.test'`)).rows[0].identity_id;
    await expect(
      db.query(`INSERT INTO users (org_id, email, password_hash, name, identity_id) VALUES ($1, 'a2@x.test', 'h', 'A', $2)`, [ORG_A, identity])
    ).rejects.toThrow(/users_org_identity/);
    await expect(db.query(`INSERT INTO identities (email, password_hash) VALUES ('B@X.test', 'h')`)).rejects.toThrow(/identities_email/);
    // The same identity in a second org is the point of T-62.
    await expect(
      db.query(`INSERT INTO users (org_id, email, password_hash, name, identity_id) VALUES ($1, 'a-in-b@x.test', 'h', 'A', $2)`, [ORG_B, identity])
    ).resolves.toBeTruthy();
  });
});

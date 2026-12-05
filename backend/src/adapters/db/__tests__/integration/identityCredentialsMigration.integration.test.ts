import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import { Client } from 'pg';

/**
 * Migration 071 (T-62b) run on a database that is at 069 (T-62a) and then lived through the window
 * before T-62b: a password changed on users only, a lockout counted on users only, a user created
 * with no identity, and a user deleted. A scratch database, as in identitiesMigration.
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
const scratchName = `stewardpos_test_cred_${Math.random().toString(36).slice(2, 10)}`;

let admin: Client;
let db: Client;

const files = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort();
const index071 = files.findIndex((f) => f.startsWith('071_'));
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

  expect(index071, '071 must exist').toBeGreaterThan(0);
  await apply(files.slice(0, index071));
  await db.query(`INSERT INTO organizations (id, name, slug) VALUES ($1, 'B', 'org-b') ON CONFLICT DO NOTHING`, [ORG_B]);
}, 120_000);

afterAll(async () => {
  await db?.end();
  await admin?.query(`DROP DATABASE IF EXISTS ${scratchName}`);
  await admin?.end();
});

describe('migration 071 identity credentials', () => {
  it('stops on a new user whose email differs only by case from another person\'s sign-in, naming it', async () => {
    await db.query(`INSERT INTO users (org_id, email, password_hash, name) VALUES ($1, 'Clash@x.test', 'h', 'A')`, [ORG_A]);
    await db.query(`INSERT INTO identities (email, password_hash) VALUES ('clash@x.test', 'h')`);
    await db.query(`INSERT INTO users (org_id, email, password_hash, name, identity_id) SELECT $1, 'owner@x.test', 'h', 'O', id FROM identities WHERE email = 'clash@x.test'`, [ORG_B]);
    try {
      await expect(apply([files[index071]])).rejects.toThrow(/differs only by case from another person's sign-in: Clash@x\.test/);
    } finally {
      await db.query(`DELETE FROM users WHERE email IN ('Clash@x.test', 'owner@x.test')`);
      await db.query(`DELETE FROM identities WHERE email = 'clash@x.test'`);
    }
  });

  it('links rows made since 069, copies credentials so a changed password survives, and reuses an orphaned identity', async () => {
    // As 069 left them: two linked users.
    await db.query(
      `INSERT INTO users (org_id, email, password_hash, name) VALUES ($1, 'a@x.test', 'hash-a', 'A'), ($2, 'b@x.test', 'hash-b', 'B')`,
      [ORG_A, ORG_B]
    );
    await db.query(
      `INSERT INTO identities (email, password_hash) SELECT email, password_hash FROM users WHERE identity_id IS NULL`
    );
    await db.query(`UPDATE users u SET identity_id = i.id FROM identities i WHERE i.email = u.email`);
    // A user deleted since 069 leaves its identity behind; the same address is then created afresh.
    await db.query(`INSERT INTO identities (email, password_hash) VALUES ('gone@x.test', 'old-hash')`);

    // The window: a password changed and a lockout counted on users only, plus two new rows.
    await db.query(
      `UPDATE users SET password_hash = 'changed-a', password_failed_count = 4, password_locked_until = $1, must_change_password = true
        WHERE email = 'a@x.test'`,
      [LOCKED]
    );
    await db.query(
      `INSERT INTO users (org_id, email, password_hash, name) VALUES ($1, 'late@x.test', 'late-hash', 'L'), ($1, 'gone@x.test', 'fresh-hash', 'G')`,
      [ORG_A]
    );

    await apply([files[index071]]);

    const { rows } = await db.query(
      `SELECT u.email, i.email AS identity_email, i.password_hash, i.password_failed_count,
              to_char(i.password_locked_until, 'YYYY-MM-DD HH24:MI:SS') AS locked, i.must_change_password
         FROM users u JOIN identities i ON i.id = u.identity_id ORDER BY u.email`
    );
    expect(rows).toEqual([
      { email: 'a@x.test', identity_email: 'a@x.test', password_hash: 'changed-a', password_failed_count: 4, locked: LOCKED, must_change_password: true },
      { email: 'b@x.test', identity_email: 'b@x.test', password_hash: 'hash-b', password_failed_count: 0, locked: null, must_change_password: false },
      { email: 'gone@x.test', identity_email: 'gone@x.test', password_hash: 'fresh-hash', password_failed_count: 0, locked: null, must_change_password: false },
      { email: 'late@x.test', identity_email: 'late@x.test', password_hash: 'late-hash', password_failed_count: 0, locked: null, must_change_password: false },
    ]);
    expect((await db.query('SELECT count(*)::int AS n FROM users WHERE identity_id IS NULL')).rows[0].n).toBe(0);
    expect((await db.query('SELECT count(*)::int AS n FROM identities')).rows[0].n).toBe(4);
  });
});

import { afterEach, beforeEach, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { describeSqlite } from './sqliteHarness';

const MIGRATIONS = path.join(__dirname, '../../../../migrations/sqlite');

function applyMigrations(db: Database.Database, from: number, to: number): void {
  const files = fs
    .readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .filter((f) => {
      const version = parseInt(f.split('_')[0], 10);
      return version >= from && version <= to;
    });
  for (const file of files) db.exec(fs.readFileSync(path.join(MIGRATIONS, file), 'utf8'));
}

describeSqlite('migration 076 (SMS opt-out) on SQLite', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-smsoptout-'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('clears form-made opt-outs and keeps STOP replies and opt-ins', () => {
    const db = new Database(path.join(dir, 'test.db'));
    applyMigrations(db, 1, 75);
    const insert = db.prepare('INSERT INTO sms_consent (id, phone, status, source, updated_at) VALUES (?, ?, ?, ?, 1)');
    insert.run('a', '5550000001', 'opted_out', 'customer_form');
    insert.run('b', '5550000002', 'opted_out', 'twilio_stop');
    insert.run('c', '5550000003', 'opted_in', 'customer_form');
    insert.run('d', '5550000004', 'opted_in', 'twilio_start');

    applyMigrations(db, 76, 76);

    const rows = db.prepare('SELECT phone, status, source FROM sms_consent ORDER BY phone').all();
    expect(rows).toEqual([
      { phone: '5550000002', status: 'opted_out', source: 'twilio_stop' },
      { phone: '5550000003', status: 'opted_in', source: 'customer_form' },
      { phone: '5550000004', status: 'opted_in', source: 'twilio_start' },
    ]);
    db.close();
  });
});

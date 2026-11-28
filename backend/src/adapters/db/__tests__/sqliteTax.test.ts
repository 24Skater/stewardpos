import { expect, it } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { describeSqlite, useFreshSqlite } from './sqliteHarness';
import { ValidationError } from '../../../utils/errors';

const MIGRATIONS = path.join(__dirname, '../../../../migrations/sqlite');

/** Apply every migration below 038, set the old single rate, then apply 038. */
function migrateWithRate(rate: number): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  const files = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    if (file.startsWith('038_')) {
      if ((db.prepare('SELECT COUNT(*) AS c FROM settings').get() as { c: number }).c === 0) {
        db.exec('INSERT INTO settings (id) VALUES (1)');
      }
      db.prepare('UPDATE settings SET tax_rate_default = ?').run(rate);
    }
    db.exec(fs.readFileSync(path.join(MIGRATIONS, file), 'utf8'));
  }
  return db;
}

describeSqlite('tax engine migration', () => {
  it('turns a 8.25% default into one 825 bps rate in a Standard class', () => {
    const db = migrateWithRate(0.0825);
    expect(db.prepare('SELECT rate_bps FROM tax_rates').all()).toEqual([{ rate_bps: 825 }]);
    expect(db.prepare('SELECT name, kind FROM tax_classes').all()).toEqual([{ name: 'Standard', kind: 'rates' }]);
    expect((db.prepare('SELECT COUNT(*) AS c FROM tax_class_rates').get() as { c: number }).c).toBe(1);
    expect(db.prepare('SELECT tax_mode, tax_rounding, tax_default_taxable FROM settings').get()).toEqual({
      tax_mode: 'exclusive',
      tax_rounding: 'order',
      tax_default_taxable: 1,
    });
    db.close();
  });

  it('creates nothing when the default rate is 0', () => {
    const db = migrateWithRate(0);
    expect((db.prepare('SELECT COUNT(*) AS c FROM tax_rates').get() as { c: number }).c).toBe(0);
    expect((db.prepare('SELECT COUNT(*) AS c FROM tax_jurisdictions').get() as { c: number }).c).toBe(0);
    db.close();
  });
});

describeSqlite('tax CRUD on SQLite', () => {
  const h = useFreshSqlite();

  it('manages jurisdictions', async () => {
    const j = await h.adapter.createTaxJurisdiction('State');
    expect(await h.adapter.updateTaxJurisdiction(j.id, 'Texas')).toEqual({ id: j.id, name: 'Texas' });
    expect(await h.adapter.updateTaxJurisdiction('missing', 'x')).toBeNull();
    expect((await h.adapter.listTaxJurisdictions()).map((x) => x.name)).toContain('Texas');
    expect(await h.adapter.deleteTaxJurisdiction(j.id)).toBe(true);
    expect(await h.adapter.deleteTaxJurisdiction(j.id)).toBe(false);
  });

  it('manages rates and refuses an unknown jurisdiction', async () => {
    const j = await h.adapter.createTaxJurisdiction('County');
    const r = await h.adapter.createTaxRate({ jurisdictionId: j.id, name: 'Local', rateBps: 150, active: true });
    expect(r).toMatchObject({ rateBps: 150, active: true });
    expect(await h.adapter.updateTaxRate(r.id, { active: false, rateBps: 200 })).toMatchObject({ active: false, rateBps: 200, name: 'Local' });
    expect(await h.adapter.updateTaxRate('missing', { name: 'x' })).toBeNull();
    await expect(h.adapter.createTaxRate({ jurisdictionId: 'nope', name: 'x', rateBps: 1, active: true })).rejects.toBeInstanceOf(ValidationError);
    expect((await h.adapter.listTaxRates()).some((x) => x.id === r.id)).toBe(true);
    expect(await h.adapter.deleteTaxRate(r.id)).toBe(true);
    expect(await h.adapter.deleteTaxRate(r.id)).toBe(false);
  });

  it('refuses a bad reference on update and cascades a jurisdiction delete', async () => {
    const j = await h.adapter.createTaxJurisdiction('Cascade');
    const r = await h.adapter.createTaxRate({ jurisdictionId: j.id, name: 'R', rateBps: 5, active: true });
    await expect(h.adapter.updateTaxRate(r.id, { jurisdictionId: 'nope' })).rejects.toBeInstanceOf(ValidationError);
    const c = await h.adapter.createTaxClass({ name: 'Linked', kind: 'rates', rateIds: [r.id] });
    await expect(h.adapter.updateTaxClass(c.id, { rateIds: ['nope'] })).rejects.toBeInstanceOf(ValidationError);
    expect((await h.adapter.listTaxClasses()).find((x) => x.id === c.id)?.rateIds).toEqual([r.id]);
    await h.adapter.deleteTaxJurisdiction(j.id);
    expect((await h.adapter.listTaxRates()).some((x) => x.id === r.id)).toBe(false);
    expect((await h.adapter.listTaxClasses()).find((x) => x.id === c.id)?.rateIds).toEqual([]);
    expect(await h.adapter.updateTaxClass(c.id, { kind: 'exempt' })).toMatchObject({ kind: 'exempt', name: 'Linked' });
  });

  it('manages classes and their rate links', async () => {
    const j = await h.adapter.createTaxJurisdiction('City');
    const r1 = await h.adapter.createTaxRate({ jurisdictionId: j.id, name: 'A', rateBps: 100, active: true });
    const r2 = await h.adapter.createTaxRate({ jurisdictionId: j.id, name: 'B', rateBps: 200, active: true });
    const c = await h.adapter.createTaxClass({ name: 'Food', kind: 'rates', rateIds: [r1.id, r1.id] });
    expect(c.rateIds).toEqual([r1.id]);
    expect((await h.adapter.updateTaxClass(c.id, { rateIds: [r2.id] }))?.rateIds).toEqual([r2.id]);
    expect(await h.adapter.updateTaxClass(c.id, { name: 'Groceries' })).toMatchObject({ name: 'Groceries', rateIds: [r2.id] });
    expect(await h.adapter.updateTaxClass('missing', { rateIds: [r1.id] })).toBeNull();
    await expect(h.adapter.createTaxClass({ name: 'Bad', kind: 'rates', rateIds: ['nope'] })).rejects.toBeInstanceOf(ValidationError);
    expect((await h.adapter.listTaxClasses()).find((x) => x.id === c.id)?.rateIds).toEqual([r2.id]);
    expect(await h.adapter.deleteTaxClass(c.id)).toBe(true);
    expect(await h.adapter.deleteTaxClass(c.id)).toBe(false);
  });
});

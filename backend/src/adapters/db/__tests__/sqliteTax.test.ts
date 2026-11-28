import { expect, it } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { describeSqlite, seedProduct, useFreshSqlite } from './sqliteHarness';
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

describeSqlite('order tax lines on SQLite', () => {
  const h = useFreshSqlite();

  it('writes the breakdown with the order, and rolls it back with a failed order', async () => {
    const { productId, variantId } = await seedProduct(h.adapter, 'Widget', 2);
    const item = (quantity: number) => ({
      productId,
      variantId,
      nameSnapshot: 'Widget',
      quantity,
      unitPrice: 5,
      lineDiscount: 0,
      lineTotal: 5 * quantity,
    });
    const taxLines = [{ rateId: null, name: 'Tax', rateBps: 800, taxableCents: 500, taxCents: 40 }];

    const order = await h.adapter.createOrder({
      items: [item(1)], subtotal: 5, taxTotal: 0.4, total: 5.4, paymentMethod: 'Cash', taxLines,
    });
    expect(h.db.prepare('SELECT rate_id, name, rate_bps, taxable_cents, tax_cents FROM order_tax_lines WHERE order_id = ?').all(order.id)).toEqual([
      { rate_id: null, name: 'Tax', rate_bps: 800, taxable_cents: 500, tax_cents: 40 },
    ]);

    await expect(
      h.adapter.createOrder({ items: [item(5)], subtotal: 25, total: 25, paymentMethod: 'Cash', taxLines })
    ).rejects.toThrow('Not enough stock');
    expect((h.db.prepare('SELECT COUNT(*) AS c FROM order_tax_lines').get() as { c: number }).c).toBe(1);
  });

  it('exposes tax settings and a product tax class to pricing', async () => {
    const { productId } = await seedProduct(h.adapter, 'Widget', 1);
    await h.adapter.updateSettings({ storeName: 'S' });
    expect(await h.adapter.getSettings()).toMatchObject({ taxMode: 'exclusive', taxRounding: 'order', taxDefaultTaxable: true });
    expect(await h.adapter.getProductById(productId)).toMatchObject({ taxClassId: null });
  });
});

describeSqlite('tax exemption, receipt lines and tax by rate on SQLite', () => {
  const h = useFreshSqlite();
  const RANGE = { from: Date.parse('2001-01-01T00:00:00.000Z'), to: Date.parse('2001-01-31T23:59:59.999Z') };
  let seq = 0;

  async function sell(taxLines: Array<{ name: string; rateBps: number; taxableCents: number; taxCents: number }>, extra = {}) {
    seq += 1;
    const { productId, variantId } = await seedProduct(h.adapter, `Widget ${seq}`, 5);
    const order = await h.adapter.createOrder({
      items: [{ productId, variantId, nameSnapshot: 'Widget', quantity: 1, unitPrice: 10, lineDiscount: 0, lineTotal: 10 }],
      subtotal: 10, taxTotal: taxLines.reduce((a, t) => a + t.taxCents, 0) / 100, total: 10, paymentMethod: 'Cash',
      taxLines: taxLines.map((t) => ({ rateId: null, ...t })),
      ...extra,
    });
    h.db.prepare('UPDATE orders SET created_at = ? WHERE id = ?').run(Date.parse('2001-01-10T10:00:00.000Z'), order.id);
    return String(order.id);
  }

  it('stores the exemption certificate and returns it with the tax lines', async () => {
    const id = await sell([], { taxExemptCertificate: 'EX-123', taxExemptReason: 'Resale' });
    expect(await h.adapter.getOrderById(id)).toMatchObject({
      taxExemptCertificate: 'EX-123', taxExemptReason: 'Resale', taxLines: [],
    });
    const plain = await sell([{ name: 'State', rateBps: 600, taxableCents: 1000, taxCents: 60 }]);
    expect(await h.adapter.getOrderById(plain)).toMatchObject({
      taxExemptCertificate: null,
      taxLines: [{ name: 'State', rateBps: 600, taxableAmount: 10, taxAmount: 0.6 }],
    });
  });

  it('sums tax by rate over a range', async () => {
    await sell([{ name: 'State', rateBps: 600, taxableCents: 1000, taxCents: 60 }, { name: 'City', rateBps: 250, taxableCents: 1000, taxCents: 25 }]);
    await sell([{ name: 'State', rateBps: 600, taxableCents: 1000, taxCents: 60 }]);
    expect(await h.adapter.getTaxByRate(RANGE)).toEqual([
      { name: 'City', rateBps: 250, orderCount: 1, taxableAmount: 10, taxAmount: 0.25 },
      { name: 'State', rateBps: 600, orderCount: 2, taxableAmount: 20, taxAmount: 1.2 },
    ]);
    expect(await h.adapter.getTaxByRate({ from: 0, to: 1 })).toEqual([]);
  });

  it('keeps a default exemption certificate on a customer', async () => {
    const c = await h.adapter.createCustomer({ name: 'Acme', taxExemptCertificate: 'EX-9' });
    expect(c.taxExemptCertificate).toBe('EX-9');
    expect((await h.adapter.getAllCustomers()).find((x) => x.id === c.id)?.taxExemptCertificate).toBe('EX-9');
    expect(await h.adapter.updateCustomer(String(c.id), { taxExemptCertificate: 'EX-10' })).toMatchObject({ taxExemptCertificate: 'EX-10' });
    expect(await h.adapter.getCustomerById(String(c.id))).toMatchObject({ taxExemptCertificate: 'EX-10' });
    expect(await h.adapter.updateCustomer(String(c.id), { name: 'Acme 2' })).toMatchObject({ taxExemptCertificate: 'EX-10' });
  });
});

describeSqlite('product tax class on SQLite', () => {
  const h = useFreshSqlite();

  it('creates with a class, keeps it on a partial edit, and clears it with null', async () => {
    const cls = await h.adapter.createTaxClass({ name: 'Food', kind: 'exempt', rateIds: [] });
    const created = await h.adapter.createProduct({ name: 'Bread', category: 'Bakery', basePrice: 3, taxClassId: cls.id, variants: [] });
    expect(created.taxClassId).toBe(cls.id);

    const edited = await h.adapter.updateProduct(String(created.id), { basePrice: 4 });
    expect(edited?.taxClassId).toBe(cls.id);
    expect((await h.adapter.getAllProducts({})).products.find((p) => p.id === created.id)?.taxClassId).toBe(cls.id);

    const cleared = await h.adapter.updateProduct(String(created.id), { taxClassId: null });
    expect(cleared?.taxClassId).toBeNull();
  });
});

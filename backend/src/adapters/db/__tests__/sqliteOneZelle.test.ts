import { afterEach, beforeEach, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { describeSqlite, MAIN_REGISTER, useFreshSqlite } from './sqliteHarness';

/**
 * T-71 on SQLite: migration 074 turns the old Zelle switch into the Zelle payment type, invoice payments carry a
 * payment type, and legacy `zelle` payments read as "Zelle" beside a custom type of that name.
 */

const MIGRATIONS = path.join(__dirname, '../../../../migrations/sqlite');
const FILE_074 = '074_one_zelle_custom_tenders.sql';

function applyMigrations(db: Database.Database, from: number, to: number): void {
  const files = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()
    .filter((f) => parseInt(f.split('_')[0], 10) >= from && parseInt(f.split('_')[0], 10) <= to);
  for (const file of files) db.exec(fs.readFileSync(path.join(MIGRATIONS, file), 'utf8'));
}

/** The data half of 074 (after the table rebuild, before the version row), to run again as a second pass. */
function dataStep(): string {
  const sql = fs.readFileSync(path.join(MIGRATIONS, FILE_074), 'utf8');
  return sql.slice(sql.indexOf('-- SQLite is one shop'), sql.indexOf('INSERT INTO schema_migrations'));
}

describeSqlite('migration 074 (one Zelle) on SQLite', () => {
  let dir: string;
  let db: Database.Database;

  const open = (name: string) => {
    db = new Database(path.join(dir, name));
    db.pragma('foreign_keys = ON');
    applyMigrations(db, 1, 73);
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-onezelle-'));
    open('test.db');
  });
  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const setSwitch = (enabled: boolean | undefined) => {
    const config = enabled === undefined ? {} : { paymentMethods: { zelle: { enabled, destination: 'pay@shop.test' } } };
    db.prepare('INSERT OR REPLACE INTO settings (id, config) VALUES (1, ?)').run(JSON.stringify(config));
  };
  const zelleRow = () => db.prepare("SELECT cashier_note, legacy_method FROM tender_types WHERE lower(name) = 'zelle'").get() as Record<string, unknown>;
  const zelle = () => db.prepare("SELECT id, enabled, reference_mode, reference_label FROM tender_types WHERE lower(name) = 'zelle'").all() as Array<Record<string, unknown>>;
  const mappings = () => db.prepare("SELECT source_id, account_ref FROM account_mappings WHERE source_kind = 'tender' ORDER BY source_id").all() as Array<Record<string, string>>;
  const mapLegacy = (ref: string) => db.prepare("INSERT INTO account_mappings (source_kind, source_id, account_ref) VALUES ('tender', 'zelle', ?)").run(ref);
  const migrate = () => applyMigrations(db, 74, 74);

  it('enables the seeded Zelle type, copies the legacy account mapping and switches the old setting off', () => {
    setSwitch(true);
    mapLegacy('1210');
    const typeId = String(zelle()[0].id);

    migrate();

    expect(zelle()).toEqual([expect.objectContaining({ id: typeId, enabled: 1, reference_mode: 'optional' })]);
    expect(mappings()).toEqual([{ source_id: `custom:${typeId}`, account_ref: '1210' }, { source_id: 'zelle', account_ref: '1210' }]);
    const config = JSON.parse((db.prepare('SELECT config FROM settings WHERE id = 1').get() as { config: string }).config);
    expect(config.paymentMethods.zelle).toEqual({ enabled: false });
    expect(zelleRow()).toMatchObject({ cashier_note: 'pay@shop.test', legacy_method: 'zelle' });
  });

  it.each([[false], [undefined]])('leaves the type off and copies nothing when the switch is %s', (state) => {
    setSwitch(state);
    mapLegacy('1210');
    migrate();
    expect(zelle()).toEqual([expect.objectContaining({ enabled: 0 })]);
    expect(mappings()).toEqual([{ source_id: 'zelle', account_ref: '1210' }]);
  });

  it('copies the destination into the note of a Zelle type left off', () => {
    setSwitch(false);
    migrate();
    expect(zelleRow()).toEqual({ cashier_note: 'pay@shop.test', legacy_method: 'zelle' });
  });

  it('keeps a note the type already has and drops the old destination either way', () => {
    setSwitch(true);
    migrate();
    db.prepare("UPDATE tender_types SET cashier_note = 'Mine' WHERE lower(name) = 'zelle'").run();
    setSwitch(true);
    db.exec(dataStep());
    expect(zelleRow().cashier_note).toBe('Mine');
    const config = JSON.parse((db.prepare('SELECT config FROM settings WHERE id = 1').get() as { config: string }).config);
    expect(config.paymentMethods.zelle).not.toHaveProperty('destination');
  });

  it('caps a long destination at 80 characters and leaves no note for a blank one', () => {
    db.prepare('INSERT OR REPLACE INTO settings (id, config) VALUES (1, ?)').run(JSON.stringify({ paymentMethods: { zelle: { enabled: false, destination: `  ${'a'.repeat(100)} ` } } }));
    migrate();
    expect(String(zelleRow().cashier_note)).toHaveLength(80);

    db.close();
    open('blank.db');
    db.prepare('INSERT OR REPLACE INTO settings (id, config) VALUES (1, ?)').run(JSON.stringify({ paymentMethods: { zelle: { enabled: false, destination: '   ' } } }));
    migrate();
    expect(zelleRow().cashier_note).toBeNull();
  });

  it('creates the type when it is missing', () => {
    setSwitch(true);
    db.prepare("DELETE FROM tender_types WHERE lower(name) = 'zelle'").run();
    migrate();
    expect(zelle()).toEqual([expect.objectContaining({ enabled: 1, reference_mode: 'optional', reference_label: 'Confirmation #' })]);
    expect(zelleRow().legacy_method).toBe('zelle');
  });

  it('does not overwrite an account the type already has', () => {
    setSwitch(true);
    mapLegacy('1210');
    const typeId = String(zelle()[0].id);
    db.prepare("INSERT INTO account_mappings (source_kind, source_id, account_ref) VALUES ('tender', ?, '1999')").run(`custom:${typeId}`);
    migrate();
    expect(mappings().find((m) => m.source_id === `custom:${typeId}`)?.account_ref).toBe('1999');
  });

  it('is idempotent: a second pass changes nothing, even after the owner switched the type off', () => {
    setSwitch(true);
    mapLegacy('1210');
    migrate();
    db.prepare("UPDATE tender_types SET enabled = 0 WHERE lower(name) = 'zelle'").run();
    const before = mappings();
    db.exec(dataStep());
    expect(zelle()).toEqual([expect.objectContaining({ enabled: 0 })]);
    expect(mappings()).toEqual(before);
  });

  it('keeps existing invoice payments through the table rebuild, and accepts a custom one after it', () => {
    db.prepare(`INSERT INTO invoices (id, number, issue_date, due_date, subtotal_cents, tax_cents, total_cents, paid_cents, created_at)
                VALUES ('i1', 1, '2026-01-01', '2026-01-31', 1000, 0, 1000, 500, 1)`).run();
    db.prepare("INSERT INTO invoice_payments (id, invoice_id, method, amount_cents, reference, created_at) VALUES ('p1', 'i1', 'zelle', 500, 'Z-1', 5)").run();
    migrate();
    expect(db.prepare('SELECT method, amount_cents, reference, tender_type_id, tender_name FROM invoice_payments').all())
      .toEqual([{ method: 'zelle', amount_cents: 500, reference: 'Z-1', tender_type_id: null, tender_name: null }]);
    const typeId = String(zelle()[0].id);
    db.prepare("INSERT INTO invoice_payments (invoice_id, method, amount_cents, created_at, tender_type_id, tender_name) VALUES ('i1', 'custom', 100, 6, ?, 'Zelle')").run(typeId);
    expect(() => db.prepare("INSERT INTO invoice_payments (invoice_id, method, amount_cents, created_at) VALUES ('i1', 'bitcoin', 1, 7)").run()).toThrow();
  });
});

describeSqlite('payment types on invoice payments and legacy Zelle on SQLite', () => {
  const h = useFreshSqlite();
  const NOW = 1_700_000_000_000;

  async function invoice(totalCents = 10_000) {
    return (await h.adapter.createInvoice({
      status: 'sent', issueDate: '2026-01-01', dueDate: '2026-01-31', notes: null, actorId: null, nowMs: NOW,
      source: { kind: 'lines', customerId: null, lines: [{ description: 'Work', quantity: 1, unitPriceCents: totalCents, lineTotalCents: totalCents }], subtotalCents: totalCents, taxCents: 0, totalCents },
    })).invoice;
  }
  const payCustom = (invoiceId: string, tenderTypeId: string, tenderName: string, amountCents: number) =>
    h.adapter.recordInvoicePayment({
      invoiceId, method: 'custom', amountCents, reference: 'REF-9', tenderTypeId, tenderName, registerId: null, drawerSessionId: null, actorId: null, nowMs: NOW,
    });
  const tenderRefs = async () =>
    (await h.adapter.getJournalFacts(NOW - 60_000, NOW + 60_000)).filter((f) => f.kind === 'tender');

  it('stores the type and name on an invoice payment and posts it to the type journal source', async () => {
    const venmo = await h.adapter.createTenderType({ name: 'Venmo', enabled: true, referenceMode: 'optional', referenceLabel: null });
    const inv = await invoice();
    const { payment } = await payCustom(inv.id, venmo.id, 'Venmo', 2500);
    await h.adapter.updateTenderType(venmo.id, { name: 'Venmo Pay' });

    expect(payment).toMatchObject({ method: 'custom', tenderTypeId: venmo.id, tenderName: 'Venmo', reference: 'REF-9' });
    expect((await h.adapter.getInvoice(inv.id))?.payments[0]).toMatchObject({ tenderTypeId: venmo.id, tenderName: 'Venmo' });
    expect(await tenderRefs()).toEqual([expect.objectContaining({ ref: `custom:${venmo.id}`, cents: 2500 })]);
  });

  it('keeps a legacy zelle invoice payment on the zelle source, and a type an invoice payment used cannot be deleted', async () => {
    const venmo = await h.adapter.createTenderType({ name: 'Venmo', enabled: true, referenceMode: 'none', referenceLabel: null });
    const inv = await invoice();
    await h.adapter.recordInvoicePayment({
      invoiceId: inv.id, method: 'zelle', amountCents: 100, reference: 'Z', registerId: null, drawerSessionId: null, actorId: null, nowMs: NOW,
    });
    await payCustom(inv.id, venmo.id, 'Venmo', 200);
    const refs = (await tenderRefs()).map((f) => f.ref).sort();
    expect(refs).toEqual(['zelle', `custom:${venmo.id}`].sort());
    expect(await h.adapter.deleteTenderType(venmo.id)).toBe('in_use');
  });

  it('lists legacy zelle payments and a custom type named Zelle as one "Zelle" line in the payment mix', async () => {
    const [seeded] = await h.adapter.listTenderTypes();
    const sale = (payments: Array<Record<string, unknown>>, total: number) =>
      h.adapter.createOrder({ items: [], subtotal: total, total, paymentMethod: 'Zelle', registerId: MAIN_REGISTER, payments });
    await sale([{ method: 'zelle', amount: 5 }], 5);
    await sale([{ method: 'custom', amount: 7, tenderTypeId: seeded.id, tenderName: 'Zelle' }], 7);
    // An order from before the payments table has only its method text.
    const old = await h.adapter.createOrder({ items: [], subtotal: 3, total: 3, paymentMethod: 'ZELLE', registerId: MAIN_REGISTER, payments: [{ method: 'cash', amount: 3 }] });
    h.db.prepare('DELETE FROM payments WHERE order_id = ?').run(String(old.id));

    const mix = await h.adapter.getPaymentMix({ from: 0, to: Date.now() + 60_000 });
    expect(mix).toEqual([{ method: 'Zelle', count: 3, amount: 15 }]);
  });
});

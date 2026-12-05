import { expect, it } from 'vitest';
import { describeSqlite, MAIN_REGISTER, useFreshSqlite } from './sqliteHarness';
import type { SqliteHarness } from './sqliteHarness';

/** Configurable tenders (T-68) on SQLite: the table, a custom payment on a sale, and what reads it back. */

const NEW_TYPE = { name: 'Venmo', enabled: true, referenceMode: 'optional', referenceLabel: 'Handle' } as const;
const DAY = 24 * 60 * 60 * 1000;

async function sellOn(h: SqliteHarness, typeId: string, name: string, extra: Record<string, unknown> = {}) {
  return h.adapter.createOrder({
    items: [],
    subtotal: 10,
    total: 10,
    paymentMethod: name,
    registerId: MAIN_REGISTER,
    payments: [{ method: 'custom', amount: 10, reference: '@shop', tenderTypeId: typeId, tenderName: name }],
    ...extra,
  });
}

describeSqlite('tender types on SQLite', () => {
  const h = useFreshSqlite();

  it('seeds Zelle, off, with an optional confirmation reference', async () => {
    expect(await h.adapter.listTenderTypes()).toEqual([
      expect.objectContaining({ name: 'Zelle', enabled: false, referenceMode: 'optional', referenceLabel: 'Confirmation #' }),
    ]);
  });

  it('creates types in order, reads one back and updates it', async () => {
    const venmo = await h.adapter.createTenderType(NEW_TYPE);
    const check = await h.adapter.createTenderType({ ...NEW_TYPE, name: 'Check', referenceMode: 'required', referenceLabel: 'Check #' });
    expect(venmo.sortOrder).toBe(1);
    expect(check.sortOrder).toBe(2);
    expect((await h.adapter.listTenderTypes()).map((t) => t.name)).toEqual(['Zelle', 'Venmo', 'Check']);

    const moved = await h.adapter.updateTenderType(check.id, { sortOrder: 0, enabled: false, referenceLabel: null });
    expect(moved).toMatchObject({ sortOrder: 0, enabled: false, referenceLabel: null, name: 'Check' });
    expect(await h.adapter.getTenderType(check.id)).toEqual(moved);
    expect(await h.adapter.updateTenderType(check.id, {})).toEqual(moved);
    expect(await h.adapter.updateTenderType('missing', { name: 'x' })).toBeNull();
    expect(await h.adapter.getTenderType('missing')).toBeNull();
  });

  it('refuses a name that differs only by case', async () => {
    await h.adapter.createTenderType(NEW_TYPE);
    await expect(h.adapter.createTenderType({ ...NEW_TYPE, name: 'venmo' })).rejects.toThrow('already exists');
    const other = await h.adapter.createTenderType({ ...NEW_TYPE, name: 'Cash App' });
    await expect(h.adapter.updateTenderType(other.id, { name: 'VENMO' })).rejects.toThrow('already exists');
  });

  it('deletes an unused type but keeps one a sale has used', async () => {
    const venmo = await h.adapter.createTenderType(NEW_TYPE);
    const spare = await h.adapter.createTenderType({ ...NEW_TYPE, name: 'Spare' });
    await sellOn(h, venmo.id, 'Venmo');

    expect(await h.adapter.deleteTenderType(venmo.id)).toBe('in_use');
    expect(await h.adapter.deleteTenderType(spare.id)).toBe('deleted');
    expect(await h.adapter.deleteTenderType(spare.id)).toBe('missing');
    expect(await h.adapter.getTenderType(venmo.id)).not.toBeNull();
  });

  it('records the type and its name on the payment, and a rename leaves old sales alone', async () => {
    const venmo = await h.adapter.createTenderType(NEW_TYPE);
    const order = await sellOn(h, venmo.id, 'Venmo');
    await h.adapter.updateTenderType(venmo.id, { name: 'Venmo Business', enabled: false });

    const read = await h.adapter.getOrderById(String(order.id));
    expect(read.payments).toEqual([
      expect.objectContaining({ method: 'custom', reference: '@shop', tenderTypeId: venmo.id, tenderName: 'Venmo' }),
    ]);
  });

  it('reports each custom type on one line under its current name, beside the built-in methods', async () => {
    const venmo = await h.adapter.createTenderType(NEW_TYPE);
    await sellOn(h, venmo.id, 'Venmo');
    await h.adapter.updateTenderType(venmo.id, { name: 'Venmo Business' });
    await sellOn(h, venmo.id, 'Venmo Business');
    await h.adapter.createOrder({ items: [], subtotal: 4, total: 4, paymentMethod: 'Cash', payments: [{ method: 'cash', amount: 4 }] });

    const range = { from: Date.now() - DAY, to: Date.now() + DAY };
    expect(await h.adapter.getPaymentMix(range)).toEqual([
      { method: 'Venmo Business', count: 2, amount: 20 },
      { method: 'cash', count: 1, amount: 4 },
    ]);
  });

  it('keeps a cashier note, trims nothing itself, and clears it with null', async () => {
    const note = await h.adapter.createTenderType({ ...NEW_TYPE, cashierNote: 'Send to 555-0100' });
    expect(note.cashierNote).toBe('Send to 555-0100');
    expect((await h.adapter.createTenderType({ ...NEW_TYPE, name: 'Plain' })).cashierNote).toBeNull();
    expect((await h.adapter.updateTenderType(note.id, { cashierNote: null }))?.cashierNote).toBeNull();
    expect((await h.adapter.updateTenderType(note.id, { cashierNote: 'Pay @shop' }))?.cashierNote).toBe('Pay @shop');
  });

  it('folds legacy zelle rows into the Zelle type under its current name, whatever the case, and keeps old and new on one line', async () => {
    const [zelle] = await h.adapter.listTenderTypes();
    await h.adapter.updateTenderType(zelle.id, { name: 'Zelle - Youth Fund', enabled: true });
    const legacy = (method: string, amount: number) =>
      h.adapter.createOrder({ items: [], subtotal: amount, total: amount, paymentMethod: method, registerId: MAIN_REGISTER, payments: [{ method: method as 'zelle', amount }] });
    await legacy('zelle', 5);
    await sellOn(h, zelle.id, 'Zelle');
    await sellOn(h, zelle.id, 'Zelle - Youth Fund');
    // A row whose method was stored in capitals still folds in.
    h.db.prepare("UPDATE payments SET method = 'ZELLE' WHERE method = 'zelle'").run();
    // An order from before the payments table has only its method text.
    const old = await legacy('Zelle', 3);
    h.db.prepare('DELETE FROM payments WHERE order_id = ?').run(String(old.id));

    const range = { from: Date.now() - DAY, to: Date.now() + DAY };
    expect(await h.adapter.getPaymentMix(range)).toEqual([{ method: 'Zelle - Youth Fund', count: 4, amount: 28 }]);
  });

  it('keeps a Zelle line for legacy zelle rows when the org has no such type, and never folds a type with no legacy method', async () => {
    const [zelle] = await h.adapter.listTenderTypes();
    await h.adapter.updateTenderType(zelle.id, { name: 'Wire' });
    h.db.prepare('UPDATE tender_types SET legacy_method = NULL WHERE id = ?').run(zelle.id);
    await h.adapter.createOrder({ items: [], subtotal: 5, total: 5, paymentMethod: 'zelle', registerId: MAIN_REGISTER, payments: [{ method: 'zelle', amount: 5 }] });
    const range = { from: Date.now() - DAY, to: Date.now() + DAY };
    expect(await h.adapter.getPaymentMix(range)).toEqual([{ method: 'Zelle', count: 1, amount: 5 }]);
  });

  it('totals a drawer session by tender, custom types by name', async () => {
    const venmo = await h.adapter.createTenderType(NEW_TYPE);
    const session = await h.adapter.openDrawerSession({ registerId: MAIN_REGISTER, openingFloat: 0 });
    await sellOn(h, venmo.id, 'Venmo');
    await sellOn(h, venmo.id, 'Venmo');
    await h.adapter.createOrder({
      items: [], subtotal: 3, total: 3, paymentMethod: 'Cash', registerId: MAIN_REGISTER, payments: [{ method: 'cash', amount: 3 }],
    });

    expect(await h.adapter.getDrawerTenderTotals(String(session.id))).toEqual([
      { name: 'Venmo', count: 2, amountCents: 2000 },
      { name: 'cash', count: 1, amountCents: 300 },
    ]);
    expect(await h.adapter.getDrawerTenderTotals('missing')).toEqual([]);
  });

  it('counts invoice payments taken on the session with the sales, and not those on another session or none, leaving expected cash alone', async () => {
    const venmo = await h.adapter.createTenderType(NEW_TYPE);
    const first = await h.adapter.openDrawerSession({ registerId: MAIN_REGISTER, openingFloat: 0 });
    const sessionId = String(first.id);
    const total = 10_000;
    const { invoice } = await h.adapter.createInvoice({
      status: 'sent', issueDate: '2026-01-01', dueDate: '2026-01-31', notes: null, actorId: null, nowMs: Date.now(),
      source: { kind: 'lines', customerId: null, lines: [{ description: 'Work', quantity: 1, unitPriceCents: total, lineTotalCents: total }], subtotalCents: total, taxCents: 0, totalCents: total },
    });
    const pay = (method: 'cash' | 'custom', amountCents: number, drawerSessionId: string | null) =>
      h.adapter.recordInvoicePayment({
        invoiceId: invoice.id, method, amountCents, reference: null, registerId: MAIN_REGISTER, drawerSessionId, actorId: null, nowMs: Date.now(),
        ...(method === 'custom' ? { tenderTypeId: venmo.id, tenderName: 'Venmo' } : {}),
      });
    await h.adapter.createOrder({
      items: [], subtotal: 3, total: 3, paymentMethod: 'Cash', registerId: MAIN_REGISTER, payments: [{ method: 'cash', amount: 3 }], drawerSessionId: sessionId,
    });
    const cashBefore = await h.adapter.getExpectedDrawerCash(sessionId);
    await pay('cash', 500, sessionId);
    await pay('custom', 700, sessionId);
    await pay('cash', 900, null);
    await h.adapter.closeDrawerSession(sessionId, 0, 0);
    const next = await h.adapter.openDrawerSession({ registerId: MAIN_REGISTER, openingFloat: 0 });
    await pay('cash', 100, String(next.id));

    expect(await h.adapter.getDrawerTenderTotals(sessionId)).toEqual([
      { name: 'cash', count: 2, amountCents: 800 },
      { name: 'Venmo', count: 1, amountCents: 700 },
    ]);
    expect(await h.adapter.getExpectedDrawerCash(sessionId)).toBe(cashBefore + 5);
  });

  it('gives the journal one source per type, stable across a rename', async () => {
    const venmo = await h.adapter.createTenderType(NEW_TYPE);
    await sellOn(h, venmo.id, 'Venmo');
    await h.adapter.updateTenderType(venmo.id, { name: 'Venmo Business' });

    const facts = await h.adapter.getJournalFacts(Date.now() - DAY, Date.now() + DAY);
    expect(facts.filter((f) => f.kind === 'tender')).toEqual([expect.objectContaining({ ref: `custom:${venmo.id}`, cents: 1000 })]);
  });
});

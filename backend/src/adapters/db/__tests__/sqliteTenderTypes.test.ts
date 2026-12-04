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

  it('reports each custom type under the name it was rung under, beside the built-in methods', async () => {
    const venmo = await h.adapter.createTenderType(NEW_TYPE);
    await sellOn(h, venmo.id, 'Venmo');
    await h.adapter.updateTenderType(venmo.id, { name: 'Venmo Business' });
    await sellOn(h, venmo.id, 'Venmo Business');
    await h.adapter.createOrder({ items: [], subtotal: 4, total: 4, paymentMethod: 'Cash', payments: [{ method: 'cash', amount: 4 }] });

    const range = { from: Date.now() - DAY, to: Date.now() + DAY };
    expect(await h.adapter.getPaymentMix(range)).toEqual([
      { method: 'Venmo', count: 1, amount: 10 },
      { method: 'Venmo Business', count: 1, amount: 10 },
      { method: 'cash', count: 1, amount: 4 },
    ]);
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

  it('gives the journal one source per type, stable across a rename', async () => {
    const venmo = await h.adapter.createTenderType(NEW_TYPE);
    await sellOn(h, venmo.id, 'Venmo');
    await h.adapter.updateTenderType(venmo.id, { name: 'Venmo Business' });

    const facts = await h.adapter.getJournalFacts(Date.now() - DAY, Date.now() + DAY);
    expect(facts.filter((f) => f.kind === 'tender')).toEqual([expect.objectContaining({ ref: `custom:${venmo.id}`, cents: 1000 })]);
  });
});

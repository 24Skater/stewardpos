import { expect, it } from 'vitest';
import { describeSqlite, MAIN_REGISTER, useFreshSqlite } from './sqliteHarness';

const RANGE = { from: 0, to: Date.now() + 60_000 };

describeSqlite('tips on SQLite', () => {
  const h = useFreshSqlite();

  it('stores the tip, publishes tipCents, and keeps it out of net sales', async () => {
    const order = await h.adapter.createOrder({ subtotal: 10, total: 12, tip: 2, paymentMethod: 'Card' });
    expect(order).toMatchObject({ tip: 2, tipCents: 200, total: 12 });
    expect(h.db.prepare('SELECT tip_cents FROM orders WHERE id = ?').get(order.id)).toEqual({ tip_cents: 200 });

    await h.adapter.createOrder({ subtotal: 5, total: 5, paymentMethod: 'Card' });
    expect(await h.adapter.getSalesTotals(RANGE)).toMatchObject({ orderCount: 2, net: 15, tips: 2 });
  });

  it('counts a cash tip in the expected drawer cash', async () => {
    const session = await h.adapter.openDrawerSession({ registerId: MAIN_REGISTER, openingFloat: 100 });
    await h.adapter.createOrder({
      subtotal: 10, total: 12, tip: 2, paymentMethod: 'Cash', drawerSessionId: session.id,
    });
    expect(await h.adapter.getExpectedDrawerCash(String(session.id))).toBe(112);
  });
});

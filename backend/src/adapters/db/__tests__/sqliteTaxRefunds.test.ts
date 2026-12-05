import { expect, it } from 'vitest';
import { describeSqlite, seedProduct, useFreshSqlite } from './sqliteHarness';

const detail = [{ rateId: null, name: 'State', rateBps: 700, cents: 70, taxableCents: 1000 }];

describeSqlite('line tax snapshot and return tax rows on SQLite', () => {
  const h = useFreshSqlite();
  const seed = () => seedProduct(h.adapter, 'Mug', 50, 10);

  it('stores line tax at the sale and writes negative rows for a return', async () => {
    const ids = await seed();
    const order = await h.adapter.createOrder({
      items: [
        { ...ids, nameSnapshot: 'Mug', quantity: 1, unitPrice: 10, lineTotal: 10, taxCents: 70, taxDetail: detail },
      ],
      subtotal: 10, taxTotal: 0.7, tip: 1, total: 11.7, paymentMethod: 'Card',
      taxLines: [{ rateId: null, name: 'State', rateBps: 700, taxableCents: 1000, taxCents: 70 }],
    });
    const fetched = (await h.adapter.getOrderById(String(order.id))) as Record<string, any>;
    expect(fetched.items[0]).toMatchObject({ taxCents: 70, taxDetail: detail });

    const ret = await h.adapter.createReturn({
      originalOrderId: order.id,
      returnNumber: 'R-T13',
      subtotal: 10, taxTotal: 0.7, tip: 1, total: 11.7,
      taxLines: [{ rateId: null, name: 'State', rateBps: 700, taxableCents: -1000, taxCents: -70 }],
      items: [
        { originalOrderItemId: fetched.items[0].id, productId: ids.productId, nameSnapshot: 'Mug',
          originalQuantity: 1, returnQuantity: 1, unitPrice: 10, lineTotal: 10 },
      ],
    });

    expect(ret).toMatchObject({ tip: 1, taxTotal: 0.7 });
    const rows = h.db
      .prepare('SELECT tax_cents, return_id FROM order_tax_lines WHERE order_id = ? ORDER BY tax_cents')
      .all(order.id) as Array<{ tax_cents: number; return_id: string | null }>;
    expect(rows.map((r) => r.tax_cents)).toEqual([-70, 70]);
    expect(rows[0].return_id).toBe(ret.id);

    const after = (await h.adapter.getOrderById(String(order.id))) as Record<string, any>;
    expect(after.taxLines).toHaveLength(1);
  });

  it('leaves line tax null when the sale supplied none', async () => {
    const ids = await seed();
    const order = await h.adapter.createOrder({
      items: [{ ...ids, nameSnapshot: 'Old', quantity: 1, unitPrice: 5, lineTotal: 5 }],
      subtotal: 5, total: 5, paymentMethod: 'Card',
    });
    const fetched = (await h.adapter.getOrderById(String(order.id))) as Record<string, any>;
    expect(fetched.items[0]).toMatchObject({ taxCents: null, taxDetail: null });
  });

  it('rolls the whole return back when a row fails', async () => {
    const order = await h.adapter.createOrder({ items: [], subtotal: 5, total: 5, paymentMethod: 'Card' });
    await expect(
      h.adapter.createReturn({
        originalOrderId: order.id, returnNumber: 'R-BAD', subtotal: 5, total: 5,
        items: [{ originalOrderItemId: null, productId: null, nameSnapshot: null, originalQuantity: 1, returnQuantity: 1, unitPrice: 5, lineTotal: 5 }],
      })
    ).rejects.toThrow();
    expect(h.db.prepare("SELECT COUNT(*) AS c FROM returns WHERE return_number = 'R-BAD'").get()).toEqual({ c: 0 });
  });
});

import { expect, it } from 'vitest';
import { describeSqlite, seedProduct, useFreshSqlite } from './sqliteHarness';

/** Queued (offline) sales on SQLite: the unique (org, idempotency key) index is what makes a replay safe. */

const ORG = '00000000-0000-0000-0000-000000000001';
const KEY = '3f6c1f0e-8f0b-4d57-9a43-0b6b3f2f2f10';

function sale(productId: string, variantId: string, extra: Record<string, unknown> = {}) {
  return {
    items: [{ productId, variantId, nameSnapshot: 'Widget', quantity: 2, unitPrice: 5, lineDiscount: 0, lineTotal: 10 }],
    subtotal: 10,
    total: 10,
    paymentMethod: 'Cash',
    idempotencyKey: KEY,
    offlineCreatedAt: 1_700_000_000_000,
    offlinePriceDiffCents: 150,
    ...extra,
  };
}

describeSqlite('offline sales on SQLite', () => {
  const h = useFreshSqlite();

  it('stores the offline fields and finds the order by its key', async () => {
    const { productId, variantId } = await seedProduct(h.adapter, 'Widget', 10);
    const order = await h.adapter.createOrder(sale(productId, variantId));

    expect(order).toMatchObject({ idempotencyKey: KEY, offlineCreatedAt: 1_700_000_000_000, offlinePriceDiffCents: 150 });
    expect((await h.adapter.getOrderByIdempotencyKey(ORG, KEY)).id).toBe(order.id);
    expect(await h.adapter.getOrderByIdempotencyKey(ORG, 'other')).toBeNull();
  });

  it('refuses a second order with the same key and takes stock once', async () => {
    const { productId, variantId } = await seedProduct(h.adapter, 'Widget', 10);
    await h.adapter.createOrder(sale(productId, variantId));

    await expect(h.adapter.createOrder(sale(productId, variantId))).rejects.toMatchObject({ code: 'DUPLICATE_IDEMPOTENCY_KEY', statusCode: 409 });

    expect(await h.adapter.getAllOrders()).toHaveLength(1);
    expect((await h.adapter.getProductById(productId)).variants[0].stock).toBe(8);
  });

  it('creates one order when two replays run together', async () => {
    const { productId, variantId } = await seedProduct(h.adapter, 'Widget', 10);
    const results = await Promise.allSettled([
      h.adapter.createOrder(sale(productId, variantId)),
      h.adapter.createOrder(sale(productId, variantId)),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await h.adapter.getAllOrders()).toHaveLength(1);
  });

  it('leaves ordinary sales without a key alone', async () => {
    const plain = await h.adapter.createOrder({ items: [], subtotal: 1, total: 1, paymentMethod: 'Cash' });
    await h.adapter.createOrder({ items: [], subtotal: 1, total: 1, paymentMethod: 'Cash' });

    expect(plain).toMatchObject({ idempotencyKey: null, offlineCreatedAt: null, offlinePriceDiffCents: null });
    expect(await h.adapter.getAllOrders()).toHaveLength(2);
  });
});

import { expect, it } from 'vitest';
import { describeSqlite, seedProduct, useFreshSqlite } from './sqliteHarness';

/** Inbound (external) orders on SQLite: the unique index is what makes a retry safe. */

const ORG = '00000000-0000-0000-0000-000000000001';

function inbound(productId: string, variantId: string, extra: Record<string, unknown> = {}) {
  return {
    items: [{ productId, variantId, nameSnapshot: 'Widget', quantity: 2, unitPrice: 5, lineDiscount: 0, lineTotal: 10 }],
    subtotal: 10,
    total: 10,
    paymentMethod: 'External (shop)',
    payments: [{ method: 'other', amount: 9, reference: 'ch_9' }],
    orgId: ORG,
    externalSource: 'shop',
    externalId: 'A-1',
    customerName: 'Ada',
    fulfillmentStatus: 'SUBMITTED',
    pickupCode: 'ABC234',
    paid: true,
    externalPaidCents: 900,
    priceMismatch: true,
    ...extra,
  };
}

describeSqlite('inbound orders on SQLite', () => {
  const h = useFreshSqlite();

  it('stores the external fields and finds the order by its external id', async () => {
    const { productId, variantId } = await seedProduct(h.adapter, 'Widget', 10);
    const order = await h.adapter.createOrder(inbound(productId, variantId));

    expect(order).toMatchObject({ externalSource: 'shop', externalId: 'A-1', fulfillmentStatus: 'SUBMITTED', pickupCode: 'ABC234', paid: true, externalPaidCents: 900, priceMismatch: true, customerName: 'Ada' });
    const found = await h.adapter.getOrderByExternalId(ORG, 'shop', 'A-1');
    expect(found.id).toBe(order.id);
    expect(found.payments.map((p: Record<string, unknown>) => [p.method, p.amount, p.reference])).toEqual([['other', 9, 'ch_9']]);
    expect(await h.adapter.getOrderByExternalId(ORG, 'shop', 'nope')).toBeNull();
  });

  it('refuses a second order with the same external id and decrements stock once', async () => {
    const { productId, variantId } = await seedProduct(h.adapter, 'Widget', 10);
    await h.adapter.createOrder(inbound(productId, variantId));

    await expect(h.adapter.createOrder(inbound(productId, variantId))).rejects.toMatchObject({ code: 'DUPLICATE_EXTERNAL_ORDER', statusCode: 409 });

    expect(await h.adapter.getAllOrders()).toHaveLength(1);
    expect((await h.adapter.getProductById(productId)).variants[0].stock).toBe(8);
  });

  it('lets a different source reuse the same external id, and in-store orders default to paid', async () => {
    const { productId, variantId } = await seedProduct(h.adapter, 'Widget', 10);
    await h.adapter.createOrder(inbound(productId, variantId));
    await h.adapter.createOrder(inbound(productId, variantId, { externalSource: 'other-app' }));
    const instore = await h.adapter.createOrder({ items: [], subtotal: 1, total: 1, paymentMethod: 'Cash' });

    expect(instore).toMatchObject({ externalSource: null, paid: true, fulfillmentStatus: null, priceMismatch: false });
  });

  it('finds variants by exact sku', async () => {
    const { productId, variantId } = await seedProduct(h.adapter, 'Widget', 10);

    expect(await h.adapter.findVariantsBySku('Widget-SKU')).toEqual([{ productId, variantId }]);
    expect(await h.adapter.findVariantsBySku('no-such-sku')).toEqual([]);
  });
});

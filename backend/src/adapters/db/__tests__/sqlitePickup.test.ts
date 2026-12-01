import { expect, it } from 'vitest';
import { describeSqlite, seedProduct, useFreshSqlite, DEFAULT_ORG, MAIN_REGISTER } from './sqliteHarness';

/** Pickup lookups, fulfillment moves and counter payment on SQLite. */

function inbound(productId: string, variantId: string, extra: Record<string, unknown> = {}) {
  return {
    items: [{ productId, variantId, nameSnapshot: 'Widget', quantity: 1, unitPrice: 10, lineDiscount: 0, lineTotal: 10 }],
    subtotal: 10,
    total: 10,
    paymentMethod: 'Pay at pickup',
    payments: [],
    orgId: DEFAULT_ORG,
    externalSource: 'shop',
    externalId: 'A-1',
    customerName: 'Ada Lovelace',
    customerPhone: '5550102000',
    fulfillmentStatus: 'READY',
    pickupCode: 'ABC234',
    paid: false,
    ...extra,
  };
}

describeSqlite('pickup orders on SQLite', () => {
  const h = useFreshSqlite();

  it('finds by status, code, name and phone, and returns every order sharing a code', async () => {
    const { productId, variantId } = await seedProduct(h.adapter, 'Widget', 20);
    const a = await h.adapter.createOrder(inbound(productId, variantId));
    const b = await h.adapter.createOrder(inbound(productId, variantId, { externalId: 'A-2', customerName: 'Bob', customerPhone: '5559998888' }));
    await h.adapter.createOrder(inbound(productId, variantId, { externalId: 'A-3', pickupCode: 'ZZZ999', fulfillmentStatus: 'COMPLETED' }));
    await h.adapter.createOrder({ items: [], subtotal: 1, total: 1, paymentMethod: 'Cash' });
    const ids = async (statuses: string[], search: Parameters<typeof h.adapter.findPickupOrderIds>[1]) =>
      (await h.adapter.findPickupOrderIds(statuses, search, 50)).sort();
    const none = { code: null, namePattern: null, phonePattern: null };

    expect(await ids(['READY'], null)).toEqual([a.id, b.id].sort());
    expect(await ids(['READY'], { ...none, code: 'ABC234' })).toEqual([a.id, b.id].sort());
    expect(await ids(['READY'], { ...none, namePattern: '%lovel%' })).toEqual([a.id]);
    expect(await ids(['READY'], { ...none, phonePattern: '%9998%' })).toEqual([b.id]);
    expect(await ids(['READY'], { ...none, code: 'ZZZ999' })).toEqual([]);
    expect(await h.adapter.findPickupOrderIds(['READY'], null, 1)).toHaveLength(1);
  });

  it('moves status once, queues order.status_changed, and refuses a stale move', async () => {
    const { productId, variantId } = await seedProduct(h.adapter, 'Widget', 20);
    const order = await h.adapter.createOrder(inbound(productId, variantId, { paid: true }));

    await h.adapter.transitionFulfillment(order.id as string, 'READY', 'PICKED_UP');

    expect((await h.adapter.getOrderById(order.id as string)).fulfillmentStatus).toBe('PICKED_UP');
    const events = h.db.prepare("SELECT payload FROM outbox_events WHERE event_type = 'order.status_changed'").all() as Array<{ payload: string }>;
    expect(events.map((e) => JSON.parse(e.payload))).toEqual([
      { orderId: order.id, externalSource: 'shop', externalId: 'A-1', pickupCode: 'ABC234', from: 'READY', to: 'PICKED_UP', paid: true },
    ]);
    await expect(h.adapter.transitionFulfillment(order.id as string, 'READY', 'AWAITING_PICKUP')).rejects.toMatchObject({ statusCode: 409 });
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM outbox_events WHERE event_type = 'order.status_changed'").get()).toEqual({ n: 1 });
  });

  it('records the tender, marks the order paid once and attaches the register', async () => {
    const { productId, variantId } = await seedProduct(h.adapter, 'Widget', 20);
    const order = await h.adapter.createOrder(inbound(productId, variantId));
    const input = {
      payments: [{ method: 'cash', amount: 10 }],
      paymentMethod: 'Cash',
      amountTendered: 20,
      changeGiven: 10,
      registerId: MAIN_REGISTER,
      drawerSessionId: null,
      giftCardActorId: null,
    };

    await h.adapter.payPickupOrder(order.id as string, input);

    const paid = await h.adapter.getOrderById(order.id as string);
    expect(paid).toMatchObject({ paid: true, paymentMethod: 'Cash', amountTendered: 20, changeGiven: 10, registerId: MAIN_REGISTER });
    expect(paid.payments.map((p: Record<string, unknown>) => [p.method, p.amount])).toEqual([['cash', 10]]);
    await expect(h.adapter.payPickupOrder(order.id as string, input)).rejects.toMatchObject({ statusCode: 409 });
    expect((await h.adapter.getOrderById(order.id as string)).payments).toHaveLength(1);
  });

  it('does not mark an order paid when the tender fails', async () => {
    const { productId, variantId } = await seedProduct(h.adapter, 'Widget', 20);
    const order = await h.adapter.createOrder(inbound(productId, variantId));

    await expect(
      h.adapter.payPickupOrder(order.id as string, {
        payments: [{ method: 'store_credit', amount: 10, reference: 'NOPE' }],
        paymentMethod: 'Store Credit',
        registerId: MAIN_REGISTER,
        drawerSessionId: null,
        giftCardActorId: null,
      })
    ).rejects.toMatchObject({ statusCode: 400 });

    expect((await h.adapter.getOrderById(order.id as string)).paid).toBe(false);
  });

  it('will not pay an in-store sale through the pickup path', async () => {
    const instore = await h.adapter.createOrder({ items: [], subtotal: 1, total: 1, paymentMethod: 'Cash' });
    await expect(
      h.adapter.payPickupOrder(instore.id as string, { payments: [], paymentMethod: 'Cash', registerId: MAIN_REGISTER, drawerSessionId: null, giftCardActorId: null })
    ).rejects.toMatchObject({ statusCode: 409 });
  });
});

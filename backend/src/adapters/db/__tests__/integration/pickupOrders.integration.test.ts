import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { connect, cleanup, tag, type Harness } from './harness';

/** Pickup lookups, fulfillment moves (with their outbox event) and counter payment against a real Postgres. */
let h: Harness;
const mark = tag();
const ORG = '00000000-0000-0000-0000-000000000001';
const REGISTER = '00000000-0000-0000-0000-0000000000b1';
let productId: string;
let variantId: string;

function inbound(externalId: string, extras: Record<string, unknown> = {}) {
  return {
    items: [{ productId, variantId, nameSnapshot: `${mark} Tea`, quantity: 1, unitPrice: 10, lineDiscount: 0, lineTotal: 10 }],
    subtotal: 10,
    discountTotal: 0,
    taxTotal: 0,
    total: 10,
    paymentMethod: 'Pay at pickup',
    payments: [],
    orgId: ORG,
    externalSource: mark,
    externalId,
    customerName: `${mark} Ada`,
    customerPhone: '5550102000',
    fulfillmentStatus: 'READY',
    pickupCode: mark.slice(-6).toUpperCase(),
    paid: false,
    ...extras,
  };
}

beforeAll(async () => {
  h = await connect();
  const product = await h.adapter.createProduct({ name: `${mark} Tea`, description: mark, category: `${mark}Drinks`, basePrice: 5, variants: [] });
  productId = String(product!.id);
  const variant = await h.adapter.createVariant(productId, { sku: `${mark}-T`, stock: 20 });
  variantId = String(variant!.id);
}, 30_000);

afterAll(async () => {
  await h.query("DELETE FROM outbox_events WHERE event_type = 'order.status_changed' AND payload->>'externalSource' = $1", [mark]);
  await cleanup(h, mark);
  await h.query('DELETE FROM orders WHERE external_source = $1', [mark]);
  await h.close();
});

describe('pickup orders', () => {
  it('finds orders sharing a code and narrows by name', async () => {
    const a = await h.adapter.createOrder(inbound(`${mark}-1`));
    const b = await h.adapter.createOrder(inbound(`${mark}-2`, { customerName: `${mark} Bob` }));
    const code = mark.slice(-6).toUpperCase();
    const none = { code: null, namePattern: null, phonePattern: null };

    expect((await h.adapter.findPickupOrderIds(['READY'], { ...none, code }, 50)).sort()).toEqual([a.id, b.id].sort());
    expect(await h.adapter.findPickupOrderIds(['READY'], { ...none, namePattern: `%${mark} bob%` }, 50)).toEqual([b.id]);
    expect(await h.adapter.findPickupOrderIds(['READY'], { ...none, phonePattern: '%0102000%', code: 'NOPE00' }, 50)).toContain(a.id);
  });

  it('moves status once and queues order.status_changed', async () => {
    const order = await h.adapter.createOrder(inbound(`${mark}-3`, { paid: true }));

    await h.adapter.transitionFulfillment(String(order.id), 'READY', 'PICKED_UP');

    const { rows } = await h.query("SELECT payload FROM outbox_events WHERE event_type = 'order.status_changed' AND payload->>'orderId' = $1", [String(order.id)]);
    expect(rows).toHaveLength(1);
    expect(rows[0].payload).toMatchObject({ from: 'READY', to: 'PICKED_UP', externalSource: mark, paid: true });
    await expect(h.adapter.transitionFulfillment(String(order.id), 'READY', 'AWAITING_PICKUP')).rejects.toMatchObject({ statusCode: 409 });
  });

  it('records tender and marks the order paid exactly once', async () => {
    const order = await h.adapter.createOrder(inbound(`${mark}-4`));
    const input = { payments: [{ method: 'cash', amount: 10 }], paymentMethod: 'Cash', amountTendered: 20, changeGiven: 10, registerId: REGISTER, drawerSessionId: null, giftCardActorId: null };

    await h.adapter.payPickupOrder(String(order.id), input);

    const paid = await h.adapter.getOrderById(String(order.id));
    expect(paid).toMatchObject({ paid: true, paymentMethod: 'Cash', changeGiven: 10 });
    expect(paid!.payments).toHaveLength(1);
    await expect(h.adapter.payPickupOrder(String(order.id), input)).rejects.toMatchObject({ statusCode: 409 });
  });
});

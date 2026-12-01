import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { connect, tag, type Harness } from './harness';

/**
 * Pickup lookups, fulfillment moves (with their outbox event) and counter payment against a real
 * Postgres, as the app role under row-level security. Two orgs share a pickup code: each sees only its
 * own, and neither can move or pay the other's order.
 */
let h: Harness;
const mark = tag();
const ORG_A = '00000000-0000-4000-8000-0000000034a1';
const ORG_B = '00000000-0000-4000-8000-0000000034b2';
const ORGS = [ORG_A, ORG_B];
const REGISTER = '00000000-0000-0000-0000-0000000000b1';
const CODE = mark.slice(-6).toUpperCase();
const NONE = { code: null, namePattern: null, phonePattern: null };

/** No items: the orders need no catalog, and org_id comes from the acting org. */
function inbound(externalId: string, extras: Record<string, unknown> = {}) {
  return {
    items: [],
    subtotal: 10,
    discountTotal: 0,
    taxTotal: 0,
    total: 10,
    paymentMethod: 'Pay at pickup',
    payments: [],
    externalSource: mark,
    externalId,
    customerName: `${mark} Ada`,
    customerPhone: '5550102000',
    fulfillmentStatus: 'READY',
    pickupCode: CODE,
    paid: false,
    ...extras,
  };
}

const payInput = { payments: [{ method: 'cash', amount: 10 }], paymentMethod: 'Cash', amountTendered: 20, changeGiven: 10, registerId: REGISTER, drawerSessionId: null, giftCardActorId: null };

beforeAll(async () => {
  h = await connect();
  for (const [i, orgId] of ORGS.entries()) {
    await h.query('INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $2) ON CONFLICT (id) DO NOTHING', [orgId, `${mark}-${i}`]);
  }
}, 30_000);

afterAll(async () => {
  // The owner is a superuser, which RLS never binds, so this reaches every org's rows.
  const mine = 'SELECT id FROM orders WHERE external_source = $1';
  await h.query("DELETE FROM outbox_events WHERE event_type = 'order.status_changed' AND payload->>'externalSource' = $1", [mark]);
  await h.query(`DELETE FROM payments WHERE order_id IN (${mine})`, [mark]);
  await h.query('DELETE FROM orders WHERE external_source = $1', [mark]);
  await h.query('DELETE FROM organizations WHERE id = ANY($1)', [ORGS]);
  await h.close();
});

describe('pickup orders', () => {
  it('finds orders sharing a code and narrows by name and phone', async () => {
    const a = await h.as(ORG_A).createOrder(inbound(`${mark}-1`));
    const b = await h.as(ORG_A).createOrder(inbound(`${mark}-2`, { customerName: `${mark} Bob`, customerPhone: '5559998888' }));
    const find = (search: object) => h.as(ORG_A).findPickupOrderIds(['READY'], { ...NONE, ...search }, 50);

    expect((await find({ code: CODE })).sort()).toEqual([a.id, b.id].sort());
    expect(await find({ namePattern: `%${mark} bob%` })).toEqual([b.id]);
    expect(await find({ phonePattern: '%9998%' })).toEqual([b.id]);
  });

  it('moves status once and queues order.status_changed', async () => {
    const order = await h.as(ORG_A).createOrder(inbound(`${mark}-3`, { paid: true }));

    await h.as(ORG_A).transitionFulfillment(String(order.id), 'READY', 'PICKED_UP');

    const { rows } = await h.query("SELECT payload FROM outbox_events WHERE event_type = 'order.status_changed' AND payload->>'orderId' = $1", [String(order.id)]);
    expect(rows).toHaveLength(1);
    expect(rows[0].payload).toMatchObject({ from: 'READY', to: 'PICKED_UP', externalSource: mark, paid: true });
    await expect(h.as(ORG_A).transitionFulfillment(String(order.id), 'READY', 'AWAITING_PICKUP')).rejects.toMatchObject({ statusCode: 409 });
  });

  it('records tender and marks the order paid exactly once', async () => {
    const order = await h.as(ORG_A).createOrder(inbound(`${mark}-4`));

    await h.as(ORG_A).payPickupOrder(String(order.id), payInput);

    const paid = await h.as(ORG_A).getOrderById(String(order.id));
    expect(paid).toMatchObject({ paid: true, paymentMethod: 'Cash', changeGiven: 10 });
    expect(paid!.payments).toHaveLength(1);
    await expect(h.as(ORG_A).payPickupOrder(String(order.id), payInput)).rejects.toMatchObject({ statusCode: 409 });
  });
});

describe('pickup orders across two orgs', () => {
  let orderB: string;

  beforeAll(async () => {
    orderB = String((await h.as(ORG_B).createOrder(inbound(`${mark}-b`, { customerName: `${mark} Zed` }))).id);
  });

  it('hides org B from org A in the list and in every kind of search', async () => {
    const asA = h.as(ORG_A);

    expect(await asA.findPickupOrderIds(['READY'], null, 50)).not.toContain(orderB);
    expect(await asA.findPickupOrderIds(['READY'], { ...NONE, code: CODE }, 50)).not.toContain(orderB);
    expect(await asA.findPickupOrderIds(['READY'], { ...NONE, namePattern: `%${mark} zed%` }, 50)).toEqual([]);
    expect(await asA.findPickupOrderIds(['READY'], { ...NONE, phonePattern: '%0102000%' }, 50)).not.toContain(orderB);
    expect(await asA.getOrderById(orderB)).toBeNull();
    expect(await h.as(ORG_B).findPickupOrderIds(['READY'], { ...NONE, namePattern: `%${mark} zed%` }, 50)).toEqual([orderB]);
  });

  it('refuses org A a move or a payment on org B\'s order and leaves it untouched', async () => {
    await expect(h.as(ORG_A).transitionFulfillment(orderB, 'READY', 'PICKED_UP')).rejects.toMatchObject({ statusCode: 409 });
    await expect(h.as(ORG_A).payPickupOrder(orderB, payInput)).rejects.toMatchObject({ statusCode: 409 });

    const { rows } = await h.query('SELECT fulfillment_status, paid FROM orders WHERE id = $1', [orderB]);
    expect(rows[0]).toMatchObject({ fulfillment_status: 'READY', paid: false });
    const payments = await h.query('SELECT 1 FROM payments WHERE order_id = $1', [orderB]);
    expect(payments.rows).toHaveLength(0);
  });
});

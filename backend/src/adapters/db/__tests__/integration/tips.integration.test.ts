import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { connect, type Harness } from './harness';

/**
 * Tips against a real Postgres: tip_cents is a BIGINT (node-pg returns it as a
 * string), it rides in the order DTO and event, and sales totals keep it out of
 * net. The orders are dated into an unused year so no other suite's rows count.
 */
let h: Harness;
const orderIds: string[] = [];
const RANGE = { from: Date.parse('2003-05-01T00:00:00.000Z'), to: Date.parse('2003-05-02T00:00:00.000Z') };

beforeAll(async () => {
  h = await connect();
}, 30_000);

afterAll(async () => {
  if (orderIds.length > 0) {
    await h.query('DELETE FROM payments WHERE order_id = ANY($1::uuid[])', [orderIds]);
    await h.query('DELETE FROM orders WHERE id = ANY($1::uuid[])', [orderIds]);
  }
  await h.close();
});

async function sale(total: number, tip: number): Promise<Record<string, unknown>> {
  const order = await h.adapter.createOrder({
    items: [], subtotal: total - tip, total, tip, paymentMethod: 'Card',
  });
  orderIds.push(String(order.id));
  await h.query("UPDATE orders SET created_at = '2003-05-01T12:00:00Z' WHERE id = $1", [order.id]);
  return order;
}

describe('tips', () => {
  it('stores the tip in cents and publishes it on the order', async () => {
    const order = await sale(12.5, 2.5);
    expect(order).toMatchObject({ tip: 2.5, tipCents: 250, total: 12.5 });
    const raw = await h.query('SELECT tip_cents FROM orders WHERE id = $1', [order.id]);
    expect(Number(raw.rows[0].tip_cents)).toBe(250);
    const fetched = await h.adapter.getOrderById(String(order.id));
    expect(fetched).toMatchObject({ tipCents: 250 });
  });

  it('defaults to no tip and keeps tips out of net sales', async () => {
    const plain = await h.adapter.createOrder({ items: [], subtotal: 5, total: 5, paymentMethod: 'Card' });
    orderIds.push(String(plain.id));
    expect(plain).toMatchObject({ tip: 0, tipCents: 0 });
    await h.query("UPDATE orders SET created_at = '2003-05-01T13:00:00Z' WHERE id = $1", [plain.id]);

    const totals = await h.adapter.getSalesTotals(RANGE);
    expect(totals).toMatchObject({ orderCount: 2, net: 15, tips: 2.5 });
  });
});

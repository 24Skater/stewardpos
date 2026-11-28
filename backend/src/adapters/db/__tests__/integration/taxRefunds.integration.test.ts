import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { connect, cleanup, tag, type Harness } from './harness';

/**
 * T-13 against a real Postgres: a sale snapshots each line's tax, and a return
 * writes negative order_tax_lines rows tagged with its id plus its own tip.
 */
let h: Harness;
const mark = tag();
let productId: string;
let variantId: string;
const orderIds: string[] = [];
const returnIds: string[] = [];

beforeAll(async () => {
  h = await connect();
  const product = await h.adapter.createProduct({
    name: `${mark} Mug`, description: mark, category: `${mark}Cat`, basePrice: 10, variants: [],
  });
  productId = String(product!.id);
  const variant = await h.adapter.createVariant(productId, { sku: `${mark}-M`, stock: 100 });
  variantId = String(variant!.id);
}, 30_000);

afterAll(async () => {
  if (returnIds.length > 0) {
    await h.query('DELETE FROM return_items WHERE return_id = ANY($1::uuid[])', [returnIds]);
    await h.query('DELETE FROM returns WHERE id = ANY($1::uuid[])', [returnIds]);
  }
  if (orderIds.length > 0) {
    await h.query('DELETE FROM payments WHERE order_id = ANY($1::uuid[])', [orderIds]);
    await h.query('DELETE FROM orders WHERE id = ANY($1::uuid[])', [orderIds]);
  }
  await cleanup(h, mark);
  await h.close();
});

const detail = [{ rateId: null, name: 'State T13', rateBps: 700, cents: 70, taxableCents: 1000 }];

describe('line tax snapshot and return tax rows', () => {
  it('stores line tax at the sale and reads it back; sale breakdown excludes return rows', async () => {
    const order = await h.adapter.createOrder({
      items: [
        { productId, variantId, nameSnapshot: 'T13 Mug', quantity: 1, unitPrice: 10, lineTotal: 10, taxCents: 70, taxDetail: detail },
      ],
      subtotal: 10, taxTotal: 0.7, tip: 1, total: 11.7, paymentMethod: 'Card',
      taxLines: [{ rateId: null, name: 'State T13', rateBps: 700, taxableCents: 1000, taxCents: 70 }],
    });
    orderIds.push(String(order.id));

    const fetched = (await h.adapter.getOrderById(String(order.id))) as Record<string, any>;
    expect(fetched.items[0]).toMatchObject({ taxCents: 70, taxDetail: detail });

    const ret = await h.adapter.createReturn({
      originalOrderId: order.id,
      returnNumber: `T13-${Date.now()}`,
      subtotal: 10, taxTotal: 0.7, tip: 1, total: 11.7,
      taxLines: [{ rateId: null, name: 'State T13', rateBps: 700, taxableCents: -1000, taxCents: -70 }],
      items: [
        { originalOrderItemId: fetched.items[0].id, productId, variantId, nameSnapshot: 'T13 Mug',
          originalQuantity: 1, returnQuantity: 1, unitPrice: 10, lineTotal: 10 },
      ],
    });
    returnIds.push(String(ret.id));

    expect(ret).toMatchObject({ tip: 1, taxTotal: 0.7 });
    const rows = await h.query('SELECT tax_cents, return_id FROM order_tax_lines WHERE order_id = $1 ORDER BY tax_cents', [order.id]);
    expect(rows.rows.map((r) => Number(r.tax_cents))).toEqual([-70, 70]);
    expect(rows.rows.filter((r) => r.return_id === ret.id)).toHaveLength(1);

    const after = (await h.adapter.getOrderById(String(order.id))) as Record<string, any>;
    expect(after.taxLines).toHaveLength(1);
    expect(after.taxLines[0].taxAmount).toBe(0.7);
  });

  it('leaves line tax null when the sale supplied none', async () => {
    const order = await h.adapter.createOrder({
      items: [{ productId, variantId, nameSnapshot: 'T13 Old', quantity: 1, unitPrice: 5, lineTotal: 5 }],
      subtotal: 5, total: 5, paymentMethod: 'Card',
    });
    orderIds.push(String(order.id));
    const fetched = (await h.adapter.getOrderById(String(order.id))) as Record<string, any>;
    expect(fetched.items[0]).toMatchObject({ taxCents: null, taxDetail: null });
  });
});

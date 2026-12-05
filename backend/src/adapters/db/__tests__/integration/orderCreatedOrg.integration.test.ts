import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { connect, cleanup, tag, type Harness } from './harness';

/**
 * T-35 on a two-org database: an order, and the order.created event it writes, belong to the org
 * that rang the sale, with no org id passed to createOrder, and the other org cannot see either.
 */
let h: Harness;
const mark = tag();
const DEFAULT_ORG = '00000000-0000-0000-0000-000000000001';
let orgB: string;
let productId: string;
let variantId: string;
let orderId: string;

beforeAll(async () => {
  h = await connect();
  const org = await h.query('INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING id', [`${mark} org`, `${mark}-org`]);
  orgB = String(org.rows[0].id);
  h.actAs(orgB);
  const product = await h.adapter.createProduct({ name: `${mark} Latte`, description: mark, category: `${mark}Drinks`, basePrice: 5, variants: [] });
  productId = String(product!.id);
  const variant = await h.adapter.createVariant(productId, { sku: `${mark}-L`, stock: 10 });
  variantId = String(variant!.id);
}, 30_000);

afterAll(async () => {
  await h.query('DELETE FROM webhook_deliveries WHERE org_id = $1', [orgB]);
  await h.query('DELETE FROM outbox_events WHERE org_id = $1', [orgB]);
  await cleanup(h, mark);
  await h.query('DELETE FROM orders WHERE id = $1', [orderId]);
  await h.query('DELETE FROM organizations WHERE id = $1', [orgB]);
  await h.close();
});

describe('order.created across orgs', () => {
  it('stamps an order made while acting as org B with org B, and hides it from org A', async () => {
    const created = await h.adapter.createOrder({
      items: [
        { productId, variantId, nameSnapshot: `${mark} Latte`, quantity: 2, unitPrice: 5, lineDiscount: 0, lineTotal: 10, notes: 'extra hot', modifiers: [{ optionId: null, name: 'Oat milk', priceDelta: 0 }] },
      ],
      subtotal: 10,
      discountTotal: 0,
      taxTotal: 0,
      total: 10,
      paymentMethod: 'Cash',
      payments: [{ method: 'cash', amount: 10 }],
    });
    orderId = String(created.id);

    const stamped = await h.query('SELECT org_id FROM orders WHERE id = $1', [orderId]);
    expect(stamped.rows[0].org_id).toBe(orgB);
    expect(await h.as(orgB).getOrderById(orderId)).not.toBeNull();
    expect(await h.as(DEFAULT_ORG).getOrderById(orderId)).toBeNull();

    const event = await h.query("SELECT org_id, payload FROM outbox_events WHERE org_id = $1 AND event_type = 'order.created'", [orgB]);
    expect(event.rows).toHaveLength(1);
    expect(event.rows[0].payload).toMatchObject({
      orderId,
      source: 'pos',
      lines: [{ name: `${mark} Latte`, quantity: 2, modifiers: [{ name: 'Oat milk' }], note: 'extra hot', lineTotal: 10 }],
    });
  });
});

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { connect, cleanup, tag, type Harness } from './harness';

/**
 * Inbound orders against a real Postgres: the (org, source, external id) unique index has to hold when
 * two requests for the same order arrive at once, and the loser must not leave a stock decrement behind.
 */
let h: Harness;
const mark = tag();
const ORG = '00000000-0000-0000-0000-000000000001';
let productId: string;
let variantId: string;

function inbound(externalId: string, extras: Record<string, unknown> = {}) {
  return {
    items: [{ productId, variantId, nameSnapshot: `${mark} Tea`, quantity: 2, unitPrice: 5, lineDiscount: 0, lineTotal: 10 }],
    subtotal: 10,
    discountTotal: 0,
    taxTotal: 0,
    total: 10,
    paymentMethod: 'External (shop)',
    payments: [{ method: 'other', amount: 10, reference: `${mark}-ref` }],
    orgId: ORG,
    externalSource: mark,
    externalId,
    fulfillmentStatus: 'SUBMITTED',
    pickupCode: 'ABC234',
    paid: true,
    externalPaidCents: 1000,
    priceMismatch: false,
    ...extras,
  };
}

async function stockNow(): Promise<number> {
  const { rows } = await h.query('SELECT stock FROM product_variants WHERE id = $1', [variantId]);
  return Number(rows[0].stock);
}

beforeAll(async () => {
  h = await connect();
  const product = await h.adapter.createProduct({ name: `${mark} Tea`, description: mark, category: `${mark}Drinks`, basePrice: 5, variants: [] });
  productId = String(product!.id);
  const variant = await h.adapter.createVariant(productId, { sku: `${mark}-T`, stock: 20 });
  variantId = String(variant!.id);
}, 30_000);

afterAll(async () => {
  await cleanup(h, mark);
  await h.close();
});

describe('inbound orders', () => {
  it('stores the external fields and reads the order back by its external id', async () => {
    const order = await h.adapter.createOrder(inbound(`${mark}-1`, { customerName: 'Ada' }));

    const found = await h.adapter.getOrderByExternalId(ORG, mark, `${mark}-1`);
    expect(found!.id).toBe(order.id);
    expect(found).toMatchObject({ fulfillmentStatus: 'SUBMITTED', pickupCode: 'ABC234', paid: true, externalPaidCents: 1000, customerName: 'Ada' });
  });

  it('creates exactly one order and decrements stock once when two requests race on one external id', async () => {
    const before = await stockNow();

    const results = await Promise.allSettled([
      h.adapter.createOrder(inbound(`${mark}-race`)),
      h.adapter.createOrder(inbound(`${mark}-race`)),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(lost.reason).toMatchObject({ code: 'DUPLICATE_EXTERNAL_ORDER', statusCode: 409 });
    const { rows } = await h.query('SELECT id FROM orders WHERE external_source = $1 AND external_id = $2', [mark, `${mark}-race`]);
    expect(rows).toHaveLength(1);
    expect(await stockNow()).toBe(before - 2);
  });

  it('finds variants by sku', async () => {
    expect(await h.adapter.findVariantsBySku(`${mark}-T`)).toEqual([{ productId, variantId }]);
    expect(await h.adapter.findVariantsBySku(`${mark}-none`)).toEqual([]);
  });
});

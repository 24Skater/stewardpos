import { randomUUID } from 'crypto';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { connect, cleanup, tag, type Harness } from './harness';

/**
 * Queued (offline) sales against a real Postgres: the (org, idempotency key) unique index has to hold
 * when two replays arrive at once, and the loser must not leave a stock decrement behind.
 */
let h: Harness;
const mark = tag();
const ORG = '00000000-0000-0000-0000-000000000001';
let productId: string;
let variantId: string;

function sale(key: string, extras: Record<string, unknown> = {}) {
  return {
    items: [{ productId, variantId, nameSnapshot: `${mark} Tea`, quantity: 2, unitPrice: 5, lineDiscount: 0, lineTotal: 10 }],
    subtotal: 10,
    discountTotal: 0,
    taxTotal: 0,
    total: 10,
    paymentMethod: 'Cash',
    payments: [{ method: 'cash', amount: 10 }],
    idempotencyKey: key,
    offlineCreatedAt: 1_700_000_000_000,
    offlinePriceDiffCents: 150,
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

describe('offline sales', () => {
  it('stores the offline fields and reads the order back by its key', async () => {
    const key = randomUUID();
    const order = await h.adapter.createOrder(sale(key));

    const found = await h.adapter.getOrderByIdempotencyKey(ORG, key);
    expect(found!.id).toBe(order.id);
    expect(found).toMatchObject({ idempotencyKey: key, offlineCreatedAt: 1_700_000_000_000, offlinePriceDiffCents: 150 });
  });

  it('creates exactly one order and decrements stock once when two replays race on one key', async () => {
    const key = randomUUID();
    const before = await stockNow();

    const results = await Promise.allSettled([h.adapter.createOrder(sale(key)), h.adapter.createOrder(sale(key))]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(lost.reason).toMatchObject({ code: 'DUPLICATE_IDEMPOTENCY_KEY', statusCode: 409 });
    const { rows } = await h.query('SELECT id FROM orders WHERE idempotency_key = $1', [key]);
    expect(rows).toHaveLength(1);
    expect(await stockNow()).toBe(before - 2);
  });

  it('finds nothing for an unknown key', async () => {
    expect(await h.adapter.getOrderByIdempotencyKey(ORG, randomUUID())).toBeNull();
  });
});

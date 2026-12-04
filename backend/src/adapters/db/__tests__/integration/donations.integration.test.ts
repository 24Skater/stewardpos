import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { connect, cleanup, tag, type Harness } from './harness';
import { DONATION_LINE_ID } from '../../donations';

/**
 * Donations (T-69) against a real Postgres: the order carries `donation_cents`, the donation line is
 * kept out of stock and item and margin reports, sales totals leave it out and report it apart, a
 * refunded donation is counted in `getReturnsTotals`, and the journal facts book it to its own source.
 * The shared database holds other suites' orders, so this file re-dates its own into 2006 and queries
 * a 2006 range.
 */
let h: Harness;
const mark = tag();
const RANGE = { from: Date.parse('2006-06-01T00:00:00Z'), to: Date.parse('2006-06-30T23:59:59Z') };
const WHEN = '2006-06-15T12:00:00Z';
let productId: string;
let variantId: string;
const orderIds: string[] = [];

beforeAll(async () => {
  h = await connect();
  const product = await h.adapter.createProduct({ name: `${mark} Tea`, description: mark, category: `${mark}Drinks`, basePrice: 5, variants: [] });
  productId = String(product!.id);
  variantId = String((await h.adapter.createVariant(productId, { sku: `${mark}-T`, stock: 10 }))!.id);
}, 30_000);

afterAll(async () => {
  await h.query('DELETE FROM return_items WHERE return_id IN (SELECT id FROM returns WHERE original_order_id = ANY($1::uuid[]))', [orderIds]);
  await h.query('DELETE FROM returns WHERE original_order_id = ANY($1::uuid[])', [orderIds]);
  await cleanup(h, mark);
  await h.query('DELETE FROM order_items WHERE order_id = ANY($1::uuid[])', [orderIds]);
  await h.query('DELETE FROM orders WHERE id = ANY($1::uuid[])', [orderIds]);
  await h.close();
});

async function donationSale() {
  const order = await h.adapter.createOrder({
    items: [
      { productId, variantId, nameSnapshot: `${mark} Tea`, quantity: 2, unitPrice: 5, lineDiscount: 0, lineTotal: 10, taxCents: 100, taxDetail: [] },
      { productId: DONATION_LINE_ID, variantId: DONATION_LINE_ID, nameSnapshot: 'Donation', quantity: 1, unitPrice: 5, lineDiscount: 0, lineTotal: 5, taxCents: 0, taxDetail: [] },
    ],
    subtotal: 15, discountTotal: 0, taxTotal: 1, total: 16, donationCents: 500,
    paymentMethod: 'Cash', payments: [{ method: 'cash', amount: 16 }],
  });
  orderIds.push(String(order.id));
  await h.query('UPDATE orders SET created_at = $2 WHERE id = $1', [order.id, WHEN]);
  return order;
}

describe('donations on Postgres', () => {
  it('stores the donation without touching stock, and labels the lines', async () => {
    const order = await donationSale();

    expect(order).toMatchObject({ donationCents: 500 });
    expect((order.items as Array<{ kind: string }>).map((i) => i.kind)).toEqual(['item', 'donation']);
    const { rows } = await h.query('SELECT stock FROM product_variants WHERE id = $1', [variantId]);
    expect(Number(rows[0].stock)).toBe(8);
    const read = await h.adapter.getOrderById(String(order.id));
    expect(read!.donationCents).toBe(500);
  });

  it('keeps it out of sales, item and margin figures and reports it as its own total', async () => {
    expect(await h.adapter.getSalesTotals(RANGE)).toMatchObject({ orderCount: 1, gross: 10, net: 11, donations: 5 });
    const top = await h.adapter.getTopProducts(RANGE, 10);
    expect(top.map((p) => p.productId)).toEqual([productId]);
    expect((await h.adapter.getMarginRows(RANGE)).map((m) => m.productId)).toEqual([productId]);
  });

  it('counts a refunded donation line in the returns totals', async () => {
    const [order] = [await h.adapter.getOrderById(orderIds[0])];
    const donation = (order!.items as Array<{ id: string; kind: string }>).find((i) => i.kind === 'donation')!;
    const ret = await h.adapter.createReturn({
      originalOrderId: orderIds[0], returnNumber: `${mark}-R1`, status: 'completed', subtotal: 5, taxTotal: 0, total: 5, refundMethod: 'cash',
      items: [{
        originalOrderItemId: donation.id, productId: DONATION_LINE_ID, variantId: DONATION_LINE_ID, nameSnapshot: 'Donation',
        originalQuantity: 1, returnQuantity: 1, unitPrice: 5, lineTotal: 5,
      }],
    });
    await h.query('UPDATE returns SET created_at = $2 WHERE id = $1', [ret!.id, WHEN]);

    expect(await h.adapter.getReturnsTotals(RANGE)).toMatchObject({ refunded: 5, donationRefunded: 5 });
  });

  it('books the donation and its refund to the donation source in the journal facts', async () => {
    const facts = (await h.adapter.getJournalFacts(RANGE.from, RANGE.to)).filter((f) => Number(f.ts) === Date.parse(WHEN));
    const sum = (kind: string) => facts.filter((f) => f.kind === kind).reduce((s, f) => s + Number(f.cents), 0);

    expect(sum('revenue')).toBe(1000);
    expect(sum('donation')).toBe(500);
    expect(sum('refund_donation')).toBe(500);
    expect(facts.filter((f) => f.kind === 'refund')).toEqual([]); // the whole refund was the donation
  });
});

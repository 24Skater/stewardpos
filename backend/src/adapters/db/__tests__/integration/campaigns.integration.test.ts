import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { connect, tag, type Harness } from './harness';
import { DONATION_LINE_ID } from '../../donations';
import { DEFAULT_ORG_ID } from '../../../../api/middleware/auth';
import { ConflictError, ValidationError } from '../../../../utils/errors';

/**
 * Campaigns (T-70) against a real Postgres as the app role under forced row-level security: org B sees,
 * edits, deletes, tags a sale with and reports none of org A's campaigns, names are unique per org ignoring
 * case, and the campaign report figures (sales, donations, refunds that follow the original sale) add up.
 * The shared database holds other suites' orders, so the figures are taken over a 2006 range with only this
 * file's orders re-dated into it. The table's forced policy is also covered by the catalogue test in
 * rls.integration.test.ts, which finds it by its org_id column.
 */
let h: Harness;
const mark = tag();
const ORG_A = '00000000-0000-4000-8000-0000000070a1';
const ORG_B = '00000000-0000-4000-8000-0000000070b2';
const RANGE = { from: Date.parse('2006-07-01T00:00:00Z'), to: Date.parse('2006-07-31T23:59:59Z') };
const WHEN = '2006-07-15T12:00:00Z';
let productId: string;
let variantId: string;
const orderIds: string[] = [];

beforeAll(async () => {
  h = await connect();
  for (const [i, orgId] of [ORG_A, ORG_B].entries()) {
    await h.query('INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $2) ON CONFLICT (id) DO NOTHING', [orgId, `${mark}-${i}`]);
  }
  h.actAs(ORG_A);
  const product = await h.adapter.createProduct({ name: `${mark} Tea`, description: mark, category: `${mark}Drinks`, basePrice: 5, variants: [] });
  productId = String(product!.id);
  variantId = String((await h.adapter.createVariant(productId, { sku: `${mark}-T`, stock: 50 }))!.id);
}, 30_000);

afterAll(async () => {
  await h.query('DELETE FROM return_items WHERE return_id IN (SELECT id FROM returns WHERE original_order_id = ANY($1::uuid[]))', [orderIds]);
  await h.query('DELETE FROM returns WHERE original_order_id = ANY($1::uuid[])', [orderIds]);
  await h.query("DELETE FROM outbox_events WHERE payload->>'orderId' = ANY($1::text[])", [orderIds]);
  await h.query('DELETE FROM payments WHERE order_id = ANY($1::uuid[])', [orderIds]);
  await h.query('DELETE FROM order_items WHERE order_id = ANY($1::uuid[])', [orderIds]);
  await h.query('DELETE FROM orders WHERE id = ANY($1::uuid[])', [orderIds]);
  await h.query('UPDATE registers SET default_campaign_id = NULL WHERE default_campaign_id IN (SELECT id FROM campaigns WHERE org_id = ANY($1))', [[ORG_A, ORG_B]]);
  await h.query('DELETE FROM campaigns WHERE org_id = ANY($1)', [[ORG_A, ORG_B]]);
  await h.query('DELETE FROM product_variants WHERE id = $1', [variantId]);
  await h.query('DELETE FROM products WHERE id = $1', [productId]);
  await h.query('DELETE FROM organizations WHERE id = ANY($1)', [[ORG_A, ORG_B]]);
  h.actAs(DEFAULT_ORG_ID);
  await h.close();
});

async function sale(campaignId: string | null, opts: { donationCents?: number; price?: number } = {}) {
  const donation = opts.donationCents ?? 0;
  const price = opts.price ?? 10;
  const total = price + donation / 100;
  const order = await h.adapter.createOrder({
    items: [
      { productId, variantId, nameSnapshot: `${mark} Tea`, quantity: 1, unitPrice: price, lineDiscount: 0, lineTotal: price, taxCents: 0, taxDetail: [] },
      ...(donation
        ? [{ productId: DONATION_LINE_ID, variantId: DONATION_LINE_ID, nameSnapshot: 'Donation', quantity: 1, unitPrice: donation / 100, lineDiscount: 0, lineTotal: donation / 100, taxCents: 0, taxDetail: [] }]
        : []),
    ],
    subtotal: total, discountTotal: 0, taxTotal: 0, total, donationCents: donation, campaignId,
    paymentMethod: 'Cash', payments: [{ method: 'cash', amount: total }],
  });
  orderIds.push(String(order.id));
  await h.query('UPDATE orders SET created_at = $2 WHERE id = $1', [order.id, WHEN]);
  return order;
}

async function refund(order: Record<string, unknown>, itemIndex: number, amount: number) {
  const item = (order.items as Array<{ id: string; productId: string }>)[itemIndex];
  const ret = await h.adapter.createReturn({
    originalOrderId: order.id, returnNumber: `${mark}-R${Math.random()}`, status: 'completed', subtotal: amount, taxTotal: 0, total: amount, refundMethod: 'cash',
    items: [{ originalOrderItemId: item.id, productId: item.productId, variantId: item.productId, nameSnapshot: 'x', originalQuantity: 1, returnQuantity: 1, unitPrice: amount, lineTotal: amount }],
  });
  await h.query('UPDATE returns SET created_at = $2 WHERE id = $1', [ret!.id, WHEN]);
}

describe('campaigns under row-level security', () => {
  it('shows org B nothing of org A, and lets each org use the same name', async () => {
    const a = h.as(ORG_A);
    const b = h.as(ORG_B);
    const mine = await a.createCampaign({ name: `${mark} Bake Sale`, goalCents: 50000 });

    expect(await b.getCampaign(mine.id)).toBeNull();
    expect((await b.listCampaigns()).map((c) => c.id)).not.toContain(mine.id);
    expect((await a.listCampaigns()).map((c) => c.id)).toContain(mine.id);

    expect(await b.updateCampaign(mine.id, { name: 'Hijacked' })).toBeNull();
    expect(await b.deleteCampaign(mine.id)).toBe('not_found');
    expect((await a.getCampaign(mine.id))?.name).toBe(`${mark} Bake Sale`);

    // Names are per org: B may take the same one.
    expect(await b.createCampaign({ name: `${mark} BAKE SALE` })).toMatchObject({ name: `${mark} BAKE SALE` });
  });

  it('refuses another org\'s campaign when tagging a sale, retagging one or reading its figures', async () => {
    const a = h.as(ORG_A);
    const b = h.as(ORG_B);
    const mine = await a.createCampaign({ name: `${mark} Mine` });
    const ordersBefore = Number((await h.query('SELECT COUNT(*) AS n FROM orders WHERE org_id = $1', [ORG_B])).rows[0].n);

    // A foreign key is not checked under row-level security, so the adapter must refuse it first.
    await expect(
      b.createOrder({ items: [], subtotal: 5, discountTotal: 0, taxTotal: 0, total: 5, campaignId: mine.id, paymentMethod: 'Cash', payments: [{ method: 'cash', amount: 5 }] })
    ).rejects.toBeInstanceOf(ValidationError);
    expect(Number((await h.query('SELECT COUNT(*) AS n FROM orders WHERE org_id = $1', [ORG_B])).rows[0].n)).toBe(ordersBefore);

    const own = await sale(null);
    await expect(h.as(ORG_A).setOrderCampaign(String(own.id), mine.id)).resolves.toEqual({ before: null, after: mine.id });
    await expect(b.setOrderCampaign(String(own.id), mine.id)).rejects.toBeInstanceOf(ValidationError);
    expect(await b.setOrderCampaign(String(own.id), null)).toBeNull(); // not B's order

    expect((await b.getCampaignTotals(null)).map((t) => t.campaignId)).not.toContain(mine.id);
  });

  it('keeps names unique within an org ignoring case', async () => {
    const a = h.as(ORG_A);
    await a.createCampaign({ name: `${mark} Unique` });

    await expect(a.createCampaign({ name: `${mark} UNIQUE` })).rejects.toBeInstanceOf(ConflictError);
  });
});

describe('campaign figures', () => {
  it('adds up sales, donations and refunds per campaign, and a refund follows its original sale', async () => {
    const a = h.as(ORG_A);
    const camp = await a.createCampaign({ name: `${mark} Figures` });
    const other = await a.createCampaign({ name: `${mark} Other` });
    const first = await sale(camp.id, { donationCents: 500 });
    await sale(camp.id, { price: 20 });
    await sale(other.id, { price: 7 });
    await sale(null, { price: 99 });
    await refund(first, 0, 4);
    await refund(first, 1, 2);

    const totals = await a.getCampaignTotals(RANGE);
    expect(totals.find((t) => t.campaignId === camp.id)).toEqual({
      campaignId: camp.id, orderCount: 2, grossCents: 3000, netCents: 3000, donationCents: 500, refundedCents: 600, donationRefundedCents: 200,
    });
    expect(totals.find((t) => t.campaignId === other.id)).toMatchObject({ orderCount: 1, grossCents: 700, refundedCents: 0 });
    expect(await a.getCampaignTotals(RANGE, other.id)).toHaveLength(1);
    expect(await a.getCampaignTotals({ from: 0, to: 1 })).toEqual([]);

    // The sales summary narrows the same way, refunds included.
    expect(await a.getSalesTotals(RANGE, { campaignId: camp.id })).toMatchObject({ orderCount: 2, net: 30, donations: 5 });
    expect(await a.getReturnsTotals(RANGE, { campaignId: camp.id })).toMatchObject({ returnCount: 2, refunded: 6, donationRefunded: 2 });
    expect((await a.searchOrders({ campaignId: other.id })).length).toBe(1);

    // And every journal fact of a campaign's sale and its refund carries the campaign name.
    const facts = (await a.getJournalFacts(RANGE.from, RANGE.to)).filter((f) => f.campaign === `${mark} Figures`);
    expect(new Set(facts.map((f) => f.kind))).toEqual(new Set(['revenue', 'donation', 'tender', 'refund', 'refund_donation', 'refund_tender']));
  });

  it('refuses to delete a campaign with sales and deletes one without', async () => {
    const a = h.as(ORG_A);
    const used = await a.createCampaign({ name: `${mark} Used` });
    const unused = await a.createCampaign({ name: `${mark} Unused` });
    await sale(used.id);

    expect(await a.deleteCampaign(used.id)).toBe('has_sales');
    expect(await a.deleteCampaign(unused.id)).toBe('deleted');
  });

  it('publishes the campaign in the order.created event', async () => {
    const camp = await h.as(ORG_A).createCampaign({ name: `${mark} Webhook` });
    const order = await sale(camp.id);

    const { rows } = await h.query("SELECT payload FROM outbox_events WHERE event_type = 'order.created' AND payload->>'orderId' = $1", [String(order.id)]);
    expect((rows[0].payload as { campaign: unknown }).campaign).toEqual({ id: camp.id, name: `${mark} Webhook` });
  });
});

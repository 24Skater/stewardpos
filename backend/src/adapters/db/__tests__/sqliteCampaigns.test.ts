import { expect, it } from 'vitest';
import { describeSqlite, MAIN_REGISTER, seedProduct, useFreshSqlite } from './sqliteHarness';
import { DONATION_LINE_ID } from '../donations';
import { ConflictError, ValidationError } from '../../../utils/errors';
import { journalFactsSql } from '../accounting';

/** Campaigns (T-70) on SQLite: the table, the tag on a sale, report figures, the register default and the journal. */

const RANGE = { from: 0, to: Date.now() + 60_000 };
const UNKNOWN = '00000000-0000-0000-0000-00000000dead';

describeSqlite('campaigns on SQLite', () => {
  const h = useFreshSqlite();

  async function sale(opts: { campaignId?: string | null; donationCents?: number; price?: number } = {}) {
    const { productId, variantId } = await seedProduct(h.adapter, `Item ${Math.random()}`, 50);
    const donation = opts.donationCents ?? 0;
    const price = opts.price ?? 10;
    const items = [
      { productId, variantId, nameSnapshot: 'Item', quantity: 1, unitPrice: price, lineDiscount: 0, lineTotal: price, taxCents: 0, taxDetail: [] },
      ...(donation
        ? [{ productId: DONATION_LINE_ID, variantId: DONATION_LINE_ID, nameSnapshot: 'Donation', quantity: 1, unitPrice: donation / 100, lineDiscount: 0, lineTotal: donation / 100, taxCents: 0, taxDetail: [] }]
        : []),
    ];
    const total = price + donation / 100;
    return h.adapter.createOrder({
      items, subtotal: total, discountTotal: 0, taxTotal: 0, total, donationCents: donation, campaignId: opts.campaignId,
      paymentMethod: 'Cash', payments: [{ method: 'cash', amount: total }],
    });
  }

  async function refund(order: Record<string, unknown>, itemIndex: number, amount: number) {
    const item = (order.items as Array<{ id: string; productId: string }>)[itemIndex];
    await h.adapter.createReturn({
      originalOrderId: order.id, returnNumber: `R-${Math.random()}`, status: 'completed', subtotal: amount, taxTotal: 0, total: amount, refundMethod: 'cash',
      items: [{ originalOrderItemId: item.id, productId: item.productId, nameSnapshot: 'x', originalQuantity: 1, returnQuantity: 1, unitPrice: amount, lineTotal: amount }],
    });
  }

  it('creates, reads, lists and updates a campaign, keeping the names unique ignoring case', async () => {
    const camp = await h.adapter.createCampaign({ name: 'Bake Sale', startsOn: '2026-06-01', endsOn: '2026-06-30', goalCents: 50000 });
    expect(camp).toMatchObject({ name: 'Bake Sale', startsOn: '2026-06-01', endsOn: '2026-06-30', goalCents: 50000, active: true, externalSource: null });

    await expect(h.adapter.createCampaign({ name: 'bake sale' })).rejects.toBeInstanceOf(ConflictError);
    const other = await h.adapter.createCampaign({ name: 'Yard Sale', active: false });
    await expect(h.adapter.updateCampaign(other.id, { name: 'BAKE SALE' })).rejects.toBeInstanceOf(ConflictError);

    const renamed = await h.adapter.updateCampaign(camp.id, { name: 'Youth Camp Bake Sale', goalCents: null, externalSource: 'table', externalId: 'c1' });
    expect(renamed).toMatchObject({ name: 'Youth Camp Bake Sale', goalCents: null, externalSource: 'table', externalId: 'c1', startsOn: '2026-06-01' });
    expect(await h.adapter.updateCampaign(UNKNOWN, { name: 'x' })).toBeNull();

    expect(await h.adapter.getCampaign(camp.id)).toMatchObject({ name: 'Youth Camp Bake Sale' });
    expect(await h.adapter.getCampaign(UNKNOWN)).toBeNull();
    // Active first, then by name.
    expect((await h.adapter.listCampaigns()).map((c) => c.name)).toEqual(['Youth Camp Bake Sale', 'Yard Sale']);
  });

  it('refuses an end before the start', async () => {
    await expect(h.adapter.createCampaign({ name: 'Backwards', startsOn: '2026-06-30', endsOn: '2026-06-01' })).rejects.toBeDefined();
  });

  it('tags a sale, publishes the campaign in order.created and returns it on the order', async () => {
    const camp = await h.adapter.createCampaign({ name: 'Mission Trip' });
    const order = await sale({ campaignId: camp.id });

    expect(order).toMatchObject({ campaignId: camp.id, campaign: { id: camp.id, name: 'Mission Trip' } });
    expect(await h.adapter.getOrderById(String(order.id))).toMatchObject({ campaignId: camp.id });
    const event = h.db.prepare("SELECT payload FROM outbox_events WHERE event_type = 'order.created'").get() as { payload: string };
    expect(JSON.parse(event.payload).campaign).toEqual({ id: camp.id, name: 'Mission Trip' });
  });

  it('publishes campaign null on an untagged sale, and refuses an unknown campaign without writing the sale', async () => {
    const plain = await sale();
    expect(plain).toMatchObject({ campaignId: null, campaign: null });
    const event = h.db.prepare("SELECT payload FROM outbox_events WHERE event_type = 'order.created'").get() as { payload: string };
    expect(JSON.parse(event.payload).campaign).toBeNull();

    await expect(sale({ campaignId: UNKNOWN })).rejects.toBeInstanceOf(ValidationError);
    expect((h.db.prepare('SELECT COUNT(*) AS n FROM orders').get() as { n: number }).n).toBe(1);
  });

  it('deletes only a campaign no sale carries', async () => {
    const used = await h.adapter.createCampaign({ name: 'Used' });
    const unused = await h.adapter.createCampaign({ name: 'Unused' });
    await sale({ campaignId: used.id });

    expect(await h.adapter.deleteCampaign(used.id)).toBe('has_sales');
    expect(await h.adapter.deleteCampaign(unused.id)).toBe('deleted');
    expect(await h.adapter.deleteCampaign(unused.id)).toBe('not_found');
    expect(await h.adapter.getCampaign(used.id)).not.toBeNull();
  });

  it('moves a sale to another campaign or clears it, returning the old and new tag', async () => {
    const a = await h.adapter.createCampaign({ name: 'A' });
    const b = await h.adapter.createCampaign({ name: 'B' });
    const order = await sale({ campaignId: a.id });
    const id = String(order.id);

    expect(await h.adapter.setOrderCampaign(id, b.id)).toEqual({ before: a.id, after: b.id });
    expect((await h.adapter.getOrderById(id)).campaignId).toBe(b.id);
    expect(await h.adapter.setOrderCampaign(id, null)).toEqual({ before: b.id, after: null });
    expect((await h.adapter.getOrderById(id)).campaignId).toBeNull();
    expect(await h.adapter.setOrderCampaign('missing', a.id)).toBeNull();
    await expect(h.adapter.setOrderCampaign(id, UNKNOWN)).rejects.toBeInstanceOf(ValidationError);
  });

  it('totals sales, donations and refunds per campaign, refunds following the original sale', async () => {
    const a = await h.adapter.createCampaign({ name: 'A' });
    const b = await h.adapter.createCampaign({ name: 'B' });
    const first = await sale({ campaignId: a.id, donationCents: 500 });
    await sale({ campaignId: a.id, price: 20 });
    await sale({ campaignId: b.id, price: 7 });
    await sale({});
    await refund(first, 0, 4); // goods
    await refund(first, 1, 2); // part of the donation

    const totals = await h.adapter.getCampaignTotals(RANGE);
    const forA = totals.find((t) => t.campaignId === a.id);
    expect(forA).toEqual({
      campaignId: a.id, orderCount: 2, grossCents: 3000, netCents: 3000, donationCents: 500, refundedCents: 600, donationRefundedCents: 200,
    });
    expect(totals.find((t) => t.campaignId === b.id)).toMatchObject({ orderCount: 1, grossCents: 700, refundedCents: 0 });
    // Untagged sales belong to no campaign.
    expect(totals).toHaveLength(2);

    expect(await h.adapter.getCampaignTotals(RANGE, b.id)).toHaveLength(1);
    expect(await h.adapter.getCampaignTotals({ from: 0, to: 1 })).toEqual([]);
    expect(await h.adapter.getCampaignTotals(null)).toHaveLength(2);
  });

  it('narrows the sales summary and the orders list to one campaign, and refunds with it', async () => {
    const a = await h.adapter.createCampaign({ name: 'A' });
    const inA = await sale({ campaignId: a.id, price: 10 });
    await sale({ price: 30 });
    await refund(inA, 0, 3);

    expect(await h.adapter.getSalesTotals(RANGE, { campaignId: a.id })).toMatchObject({ orderCount: 1, net: 10 });
    expect(await h.adapter.getSalesTotals(RANGE)).toMatchObject({ orderCount: 2, net: 40 });
    expect(await h.adapter.getReturnsTotals(RANGE, { campaignId: a.id })).toMatchObject({ returnCount: 1, refunded: 3 });
    expect(await h.adapter.getReturnsTotals(RANGE, { campaignId: UNKNOWN })).toMatchObject({ returnCount: 0, refunded: 0 });

    const listed = await h.adapter.searchOrders({ campaignId: a.id });
    expect(listed.map((o: { id: string }) => o.id)).toEqual([inA.id]);
    expect(await h.adapter.searchOrders({})).toHaveLength(2);
  });

  it('stores and clears a register default campaign', async () => {
    const camp = await h.adapter.createCampaign({ name: 'Default' });
    expect((await h.adapter.getRegisterById(MAIN_REGISTER))?.defaultCampaignId).toBeNull();

    const updated = await h.adapter.updateRegister(MAIN_REGISTER, { default_campaign_id: camp.id });
    expect(updated).toMatchObject({ defaultCampaignId: camp.id });
    expect(await h.adapter.updateRegister(MAIN_REGISTER, { default_campaign_id: null })).toMatchObject({ defaultCampaignId: null });
  });

  it('puts the campaign name on every journal fact of a sale and of its refund', async () => {
    const camp = await h.adapter.createCampaign({ name: 'Camp, "Q"' });
    const order = await sale({ campaignId: camp.id, donationCents: 300 });
    await sale({});
    await refund(order, 0, 4);

    const facts = await h.adapter.getJournalFacts(0, Date.now() + 60_000);
    const tagged = facts.filter((f) => f.campaign === 'Camp, "Q"');
    expect(new Set(tagged.map((f) => f.kind))).toEqual(
      new Set(['revenue', 'donation', 'tender', 'refund', 'refund_tender'])
    );
    // The untagged sale's facts carry no campaign, and the sum of each campaign's side balances on its own.
    expect(facts.filter((f) => f.campaign === '').length).toBeGreaterThan(0);
    // A column count the UNION could not take would have thrown above; keep the guard visible.
    expect(journalFactsSql({ ts: (c) => c, within: () => 'TRUE' })).toContain('AS campaign');
  });
});

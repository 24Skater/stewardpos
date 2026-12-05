import { expect, it } from 'vitest';
import { describeSqlite, seedProduct, useFreshSqlite } from './sqliteHarness';
import { DONATION_LINE_ID } from '../donations';
import { GIFT_CARD_LINE_ID } from '../giftCardLedger';

const RANGE = { from: 0, to: Date.now() + 60_000 };

describeSqlite('donations on SQLite', () => {
  const h = useFreshSqlite();

  async function donationSale(donationCents = 500) {
    const { productId, variantId } = await seedProduct(h.adapter, 'Widget', 10);
    const order = await h.adapter.createOrder({
      items: [
        { productId, variantId, nameSnapshot: 'Widget', quantity: 2, unitPrice: 5, lineDiscount: 0, lineTotal: 10, taxCents: 1, taxDetail: [] },
        {
          productId: DONATION_LINE_ID, variantId: DONATION_LINE_ID, nameSnapshot: 'Donation', quantity: 1,
          unitPrice: donationCents / 100, lineDiscount: 0, lineTotal: donationCents / 100, taxCents: 0, taxDetail: [],
        },
      ],
      subtotal: 10 + donationCents / 100, discountTotal: 0, taxTotal: 0.01, total: 10.01 + donationCents / 100,
      donationCents, paymentMethod: 'Cash', payments: [{ method: 'cash', amount: 10.01 + donationCents / 100 }],
    });
    return { order, productId, variantId };
  }

  const stockOf = (variantId: string) =>
    (h.db.prepare('SELECT stock FROM product_variants WHERE id = ?').get(variantId) as { stock: number }).stock;

  it('stores the donation, takes no stock for it, and labels the line in the order and its webhook', async () => {
    const { order, variantId } = await donationSale();

    expect(await stockOf(variantId)).toBe(8);
    expect(order).toMatchObject({ donationCents: 500 });
    expect((order.items as Array<{ kind: string }>).map((i) => i.kind)).toEqual(['item', 'donation']);

    const read = await h.adapter.getOrderById(String(order.id));
    expect(read.donationCents).toBe(500);
    expect(read.items.map((i: { kind: string }) => i.kind).sort()).toEqual(['donation', 'item']);

    const event = h.db.prepare("SELECT payload FROM outbox_events WHERE event_type = 'order.created'").get() as { payload: string };
    const payload = JSON.parse(event.payload);
    expect(payload.lines.map((l: { kind: string; lineTotal: number }) => [l.kind, l.lineTotal])).toEqual([['item', 10], ['donation', 5]]);
    expect(payload.donationCents).toBe(500);
  });

  it('defaults to no donation on an ordinary sale', async () => {
    const { productId, variantId } = await seedProduct(h.adapter, 'Widget', 10);
    const order = await h.adapter.createOrder({
      items: [{ productId, variantId, nameSnapshot: 'Widget', quantity: 1, unitPrice: 5, lineDiscount: 0, lineTotal: 5 }],
      subtotal: 5, discountTotal: 0, taxTotal: 0, total: 5, paymentMethod: 'Cash', payments: [{ method: 'cash', amount: 5 }],
    });
    expect(order.donationCents).toBe(0);
  });

  it('keeps the donation out of sales figures and reports it as its own total', async () => {
    await donationSale();

    expect(await h.adapter.getSalesTotals(RANGE)).toMatchObject({ orderCount: 1, gross: 10, net: 10.01, donations: 5 });
    expect(await h.adapter.getSalesByDay(RANGE)).toMatchObject([{ gross: 10, net: 10.01 }]);
    expect(await h.adapter.getSalesByCashier(RANGE)).toMatchObject([{ gross: 10, net: 10.01 }]);
  });

  it('leaves the donation out of item, product-count and margin reports', async () => {
    const { productId } = await donationSale();

    const top = await h.adapter.getTopProducts(RANGE, 10);
    expect(top.map((p) => p.productId)).toEqual([productId]);
    expect(top[0]).toMatchObject({ quantity: 2, revenue: 10 });
    const margin = await h.adapter.getMarginRows(RANGE);
    expect(margin.map((m) => m.productId)).toEqual([productId]);
  });

  it('a donation-only sale adds nothing to sales, item or margin figures, counts as a transaction and shows in donations (T-72)', async () => {
    const order = await h.adapter.createOrder({
      items: [{
        productId: DONATION_LINE_ID, variantId: DONATION_LINE_ID, nameSnapshot: 'Donation', quantity: 1,
        unitPrice: 5, lineDiscount: 0, lineTotal: 5, taxCents: 0, taxDetail: [],
      }],
      subtotal: 5, discountTotal: 0, taxTotal: 0, total: 5, donationCents: 500,
      paymentMethod: 'Cash', payments: [{ method: 'cash', amount: 5 }],
    });

    expect(order).toMatchObject({ donationCents: 500, total: 5 });
    expect(await h.adapter.getSalesTotals(RANGE)).toMatchObject({ orderCount: 1, gross: 0, net: 0, donations: 5 });
    expect(await h.adapter.getSalesByDay(RANGE)).toMatchObject([{ gross: 0, net: 0 }]);
  });

  it('keeps a gift card and a donation apart', async () => {
    const { productId, variantId } = await seedProduct(h.adapter, 'Widget', 10);
    await h.adapter.createOrder({
      items: [
        { productId, variantId, nameSnapshot: 'Widget', quantity: 1, unitPrice: 5, lineDiscount: 0, lineTotal: 5 },
        { productId: GIFT_CARD_LINE_ID, variantId: GIFT_CARD_LINE_ID, nameSnapshot: 'Gift card', quantity: 1, unitPrice: 20, lineDiscount: 0, lineTotal: 20 },
        { productId: DONATION_LINE_ID, variantId: DONATION_LINE_ID, nameSnapshot: 'Donation', quantity: 1, unitPrice: 3, lineDiscount: 0, lineTotal: 3 },
      ],
      subtotal: 28, discountTotal: 0, taxTotal: 0, total: 28, giftCardSoldCents: 2000, donationCents: 300,
      paymentMethod: 'Cash', payments: [{ method: 'cash', amount: 28 }],
    });

    expect(await h.adapter.getSalesTotals(RANGE)).toMatchObject({ gross: 5, net: 5, donations: 3 });
  });

  it('refunds a donation line in full, counts it apart from the sale, and adds no stock', async () => {
    const { order, variantId } = await donationSale();
    const donation = (order.items as Array<{ id: string; productId: string }>)[1];
    await h.adapter.createReturn({
      originalOrderId: order.id, returnNumber: 'R-1', status: 'completed', subtotal: 5, taxTotal: 0, total: 5, refundMethod: 'cash',
      items: [{
        originalOrderItemId: donation.id, productId: donation.productId, variantId: DONATION_LINE_ID, nameSnapshot: 'Donation',
        originalQuantity: 1, returnQuantity: 1, unitPrice: 5, lineTotal: 5,
      }],
    });

    const returns = await h.adapter.getReturnsTotals(RANGE);
    expect(returns).toMatchObject({ refunded: 5, donationRefunded: 5 });
    const [{ id }] = h.db.prepare('SELECT id FROM returns').all() as Array<{ id: string }>;
    await h.adapter.restockReturnItems(id);
    expect(await stockOf(variantId)).toBe(8);
  });

  it('reports no refunded donation when only goods came back', async () => {
    const { order } = await donationSale();
    const [item] = order.items as Array<{ id: string; productId: string }>;
    await h.adapter.createReturn({
      originalOrderId: order.id, returnNumber: 'R-2', status: 'completed', subtotal: 5, taxTotal: 0, total: 5, refundMethod: 'cash',
      items: [{ originalOrderItemId: item.id, productId: item.productId, nameSnapshot: 'Widget', originalQuantity: 2, returnQuantity: 1, unitPrice: 5, lineTotal: 5 }],
    });
    expect(await h.adapter.getReturnsTotals(RANGE)).toMatchObject({ refunded: 5, donationRefunded: 0 });
  });

  it('totals a drawer session\'s donations apart from its expected cash', async () => {
    const register = h.db.prepare("SELECT id FROM registers LIMIT 1").get() as { id: string } | undefined;
    const registerId = register?.id ?? null;
    const session = await h.adapter.openDrawerSession({ openingFloat: 100, openedBy: null, registerId } as never);
    await h.adapter.createOrder({
      items: [], subtotal: 5, discountTotal: 0, taxTotal: 0, total: 5, donationCents: 500,
      paymentMethod: 'Cash', payments: [{ method: 'cash', amount: 5 }], drawerSessionId: session.id,
    });
    await h.adapter.createOrder({
      items: [], subtotal: 7, discountTotal: 0, taxTotal: 0, total: 7, paymentMethod: 'Cash',
      payments: [{ method: 'cash', amount: 7 }], drawerSessionId: session.id,
    });

    expect(await h.adapter.getDrawerDonations(String(session.id))).toBe(5);
    expect(await h.adapter.getDrawerDonations('missing')).toBe(0);
    // The donation is cash in the drawer like any other sale.
    expect(await h.adapter.getExpectedDrawerCash(String(session.id))).toBe(112);
  });
});

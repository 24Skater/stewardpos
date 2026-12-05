import { expect, it } from 'vitest';
import { describeSqlite, useFreshSqlite, seedProduct } from './sqliteHarness';
import { ConflictError, NotFoundError, ValidationError } from '../../../utils/errors';

describeSqlite('vendors and purchase orders on SQLite', () => {
  const h = useFreshSqlite();

  const vendor = async (name = 'Acme') => (await h.adapter.createVendor({ name, email: 'v@example.com' })).id;
  const stockOf = (variantId: string) =>
    (h.db.prepare('SELECT stock, unit_cost_cents FROM product_variants WHERE id = ?').get(variantId) as { stock: number; unit_cost_cents: number | null });
  const events = (type: string) => h.db.prepare('SELECT payload FROM outbox_events WHERE event_type = ?').all(type).length;

  async function sentOrder(lines: Array<{ productId: string; variantId?: string; qty: number; costCents: number }>) {
    const created = await h.adapter.createPurchaseOrder({
      vendorId: await vendor(),
      expectedAt: '2026-03-01',
      notes: null,
      lines: lines.map((l) => ({ productId: l.productId, variantId: l.variantId, qtyOrdered: l.qty, unitCostCents: l.costCents })),
      actorId: null,
      nowMs: 1_700_000_000_000,
    });
    return h.adapter.transitionPurchaseOrder(created.id, 'sent');
  }

  it('creates, reads, patches and lists vendors, and refuses a duplicate external id', async () => {
    const a = await h.adapter.createVendor({ name: 'Zed', externalSource: 'qb', externalId: '1' });
    await h.adapter.createVendor({ name: 'Acme' });
    expect((await h.adapter.listVendors()).map((v) => v.name)).toEqual(['Acme', 'Zed']);
    expect(await h.adapter.updateVendor(a.id, { phone: '555' })).toMatchObject({ name: 'Zed', phone: '555', externalId: '1' });
    expect(await h.adapter.updateVendor('missing', { phone: '1' })).toBeNull();
    expect(await h.adapter.getVendor('missing')).toBeNull();
    expect((await h.adapter.getVendor(a.id))?.name).toBe('Zed');
    await expect(h.adapter.createVendor({ name: 'Dup', externalSource: 'qb', externalId: '1' })).rejects.toThrow();
  });

  it('numbers purchase orders sequentially and totals them in cents', async () => {
    const { productId, variantId } = await seedProduct(h.adapter, 'Widget', 5);
    const v = await vendor();
    const make = () =>
      h.adapter.createPurchaseOrder({
        vendorId: v, expectedAt: null, notes: 'n', actorId: null, nowMs: 5,
        lines: [{ productId, qtyOrdered: 3, unitCostCents: 199 }],
      });
    const first = await make();
    const second = await make();
    expect([first.number, second.number]).toEqual([1, 2]);
    expect(first).toMatchObject({ displayNumber: 'PO-000001', status: 'draft', totalCents: 597, vendorName: 'Acme' });
    expect(first.lines[0].variantId).toBe(variantId);
    expect((await h.adapter.getPurchaseOrder(second.id))?.number).toBe(2);
    expect(await h.adapter.getPurchaseOrder('missing')).toBeNull();
    const list = await h.adapter.listPurchaseOrders({ status: 'draft', vendorId: v }, 1, 0);
    expect(list.total).toBe(2);
    expect(list.purchaseOrders.map((p) => p.number)).toEqual([2]);
  });

  it('refuses an unknown vendor or product and a multi-variant line without a variantId', async () => {
    const { productId } = await seedProduct(h.adapter, 'Widget', 5);
    const input = { expectedAt: null, notes: null, actorId: null, nowMs: 1 };
    await expect(
      h.adapter.createPurchaseOrder({ ...input, vendorId: 'missing', lines: [{ productId, qtyOrdered: 1, unitCostCents: 1 }] })
    ).rejects.toBeInstanceOf(NotFoundError);
    const v = await vendor();
    await expect(
      h.adapter.createPurchaseOrder({ ...input, vendorId: v, lines: [{ productId: 'nope', qtyOrdered: 1, unitCostCents: 1 }] })
    ).rejects.toBeInstanceOf(ValidationError);
    await h.adapter.createVariant(productId, { sku: 'W-2', stock: 0 });
    await expect(
      h.adapter.createPurchaseOrder({ ...input, vendorId: v, lines: [{ productId, qtyOrdered: 1, unitCostCents: 1 }] })
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('edits only a draft, replacing lines, and rolls the number back on failure', async () => {
    const { productId } = await seedProduct(h.adapter, 'Widget', 5);
    const v = await vendor();
    const po = await h.adapter.createPurchaseOrder({
      vendorId: v, expectedAt: null, notes: null, actorId: null, nowMs: 1,
      lines: [{ productId, qtyOrdered: 1, unitCostCents: 100 }],
    });
    const edited = await h.adapter.updatePurchaseOrder(po.id, {
      notes: 'rush', expectedAt: '2026-04-01', vendorId: await vendor('Beta'),
      lines: [{ productId, qtyOrdered: 4, unitCostCents: 50 }],
    });
    expect(edited).toMatchObject({ notes: 'rush', expectedAt: '2026-04-01', vendorName: 'Beta', totalCents: 200 });
    expect(edited.lines).toHaveLength(1);
    await expect(h.adapter.updatePurchaseOrder(po.id, { vendorId: 'missing' })).rejects.toBeInstanceOf(NotFoundError);
    await expect(h.adapter.updatePurchaseOrder('missing', {})).rejects.toBeInstanceOf(NotFoundError);

    await h.adapter.transitionPurchaseOrder(po.id, 'sent');
    await expect(h.adapter.updatePurchaseOrder(po.id, { notes: 'late' })).rejects.toBeInstanceOf(ConflictError);

    await expect(
      h.adapter.createPurchaseOrder({
        vendorId: v, expectedAt: null, notes: null, actorId: null, nowMs: 1,
        lines: [{ productId: 'nope', qtyOrdered: 1, unitCostCents: 1 }],
      })
    ).rejects.toBeInstanceOf(ValidationError);
    const next = await h.adapter.createPurchaseOrder({
      vendorId: v, expectedAt: null, notes: null, actorId: null, nowMs: 1,
      lines: [{ productId, qtyOrdered: 1, unitCostCents: 1 }],
    });
    expect(next.number).toBe(2);
  });

  it('sends once (with an event), cancels before receiving, and closes', async () => {
    const { productId } = await seedProduct(h.adapter, 'Widget', 5);
    const sent = await sentOrder([{ productId, qty: 2, costCents: 100 }]);
    expect(sent.status).toBe('sent');
    expect(events('purchase_order.sent')).toBe(1);
    await expect(h.adapter.transitionPurchaseOrder(sent.id, 'sent')).rejects.toBeInstanceOf(ConflictError);
    expect((await h.adapter.transitionPurchaseOrder(sent.id, 'cancelled')).status).toBe('cancelled');
    await expect(h.adapter.transitionPurchaseOrder(sent.id, 'closed')).rejects.toBeInstanceOf(ConflictError);
    await expect(h.adapter.transitionPurchaseOrder('missing', 'sent')).rejects.toBeInstanceOf(NotFoundError);

    const other = await sentOrder([{ productId, qty: 2, costCents: 100 }]);
    expect((await h.adapter.transitionPurchaseOrder(other.id, 'closed')).status).toBe('closed');
  });

  it('receives partly then fully: adds stock, sets cost, moves status, emits received once', async () => {
    const { productId, variantId } = await seedProduct(h.adapter, 'Widget', 5);
    const po = await sentOrder([{ productId, qty: 10, costCents: 200 }]);
    const lineId = po.lines[0].id;

    const part = await h.adapter.receivePurchaseOrder(po.id, [{ lineId, qty: 4, unitCostCents: 250 }]);
    expect(part.receivedInFull).toBe(false);
    expect(part.purchaseOrder).toMatchObject({ status: 'partly_received' });
    expect(part.purchaseOrder.lines[0].qtyReceived).toBe(4);
    expect(stockOf(variantId)).toEqual({ stock: 9, unit_cost_cents: 250 });
    expect(events('purchase_order.received')).toBe(0);

    const rest = await h.adapter.receivePurchaseOrder(po.id, [{ lineId, qty: 6 }]);
    expect(rest).toMatchObject({ receivedInFull: true, purchaseOrder: { status: 'received' } });
    expect(stockOf(variantId)).toEqual({ stock: 15, unit_cost_cents: 200 });
    expect(events('purchase_order.received')).toBe(1);
  });

  it('refuses over-receiving, a draft, a cancelled order and a deleted variant, changing nothing', async () => {
    const a = await seedProduct(h.adapter, 'A', 1);
    const b = await seedProduct(h.adapter, 'B', 1);
    const po = await sentOrder([
      { productId: a.productId, qty: 2, costCents: 100 },
      { productId: b.productId, qty: 2, costCents: 100 },
    ]);
    const [la, lb] = po.lines;

    // The second line is over-received, so the first line's stock must roll back too.
    await expect(
      h.adapter.receivePurchaseOrder(po.id, [{ lineId: la.id, qty: 1 }, { lineId: lb.id, qty: 3 }])
    ).rejects.toBeInstanceOf(ConflictError);
    expect(stockOf(a.variantId).stock).toBe(1);
    expect((await h.adapter.getPurchaseOrder(po.id))?.status).toBe('sent');

    h.db.prepare('DELETE FROM product_variants WHERE id = ?').run(b.variantId);
    await expect(h.adapter.receivePurchaseOrder(po.id, [{ lineId: la.id, qty: 1 }, { lineId: lb.id, qty: 1 }])).rejects.toBeInstanceOf(ValidationError);
    expect(stockOf(a.variantId).stock).toBe(1);

    await expect(h.adapter.receivePurchaseOrder('missing', [{ lineId: la.id, qty: 1 }])).rejects.toBeInstanceOf(NotFoundError);

    const draft = await h.adapter.createPurchaseOrder({
      vendorId: await vendor(), expectedAt: null, notes: null, actorId: null, nowMs: 1,
      lines: [{ productId: a.productId, qtyOrdered: 1, unitCostCents: 1 }],
    });
    await expect(h.adapter.receivePurchaseOrder(draft.id, [{ lineId: draft.lines[0].id, qty: 1 }])).rejects.toBeInstanceOf(ConflictError);

    await h.adapter.transitionPurchaseOrder(draft.id, 'sent');
    await h.adapter.transitionPurchaseOrder(draft.id, 'cancelled');
    await expect(h.adapter.receivePurchaseOrder(draft.id, [{ lineId: draft.lines[0].id, qty: 1 }])).rejects.toBeInstanceOf(ConflictError);
    expect(stockOf(a.variantId).stock).toBe(1);
  });

  it('survives deleting a product that an order names', async () => {
    const { productId } = await seedProduct(h.adapter, 'Gone', 1);
    const po = await sentOrder([{ productId, qty: 1, costCents: 1 }]);
    await h.adapter.deleteProduct(productId);
    expect((await h.adapter.getPurchaseOrder(po.id))?.lines).toHaveLength(1);
  });

  it('joins the product name and SKU onto each line', async () => {
    const { productId } = await seedProduct(h.adapter, 'Widget', 5);
    const po = await sentOrder([{ productId, qty: 2, costCents: 100 }]);
    expect((await h.adapter.getPurchaseOrder(po.id))?.lines[0]).toMatchObject({ productName: 'Widget', sku: 'Widget-SKU' });
  });

  it('finds the vendor a variant was last ordered from, ignoring cancelled orders', async () => {
    const { productId, variantId } = await seedProduct(h.adapter, 'Widget', 1);
    expect(await h.adapter.getLastPoVendors([])).toEqual([]);
    const order = async (name: string, cost: number) => {
      const v = (await h.adapter.createVendor({ name })).id;
      return h.adapter.createPurchaseOrder({
        vendorId: v, expectedAt: null, notes: null, actorId: null, nowMs: 1,
        lines: [{ productId, qtyOrdered: 1, unitCostCents: cost }],
      });
    };
    await order('Old', 100);
    const newer = await order('New', 200);
    const cancelled = await order('Cancelled', 300);
    await h.adapter.transitionPurchaseOrder(cancelled.id, 'cancelled');
    expect(await h.adapter.getLastPoVendors([variantId, 'other'])).toEqual([
      { variantId, vendorId: newer.vendorId, vendorName: 'New', unitCostCents: 200 },
    ]);
  });

  it('sums margin per product from the last received cost, leaving uncosted units out of cost', async () => {
    const costed = await seedProduct(h.adapter, 'Costed', 5);
    const bare = await seedProduct(h.adapter, 'Bare', 5);
    h.db.prepare('UPDATE product_variants SET unit_cost_cents = 300 WHERE id = ?').run(costed.variantId);
    const sell = (p: { productId: string; variantId: string }, name: string, qty: number, price: number) =>
      h.adapter.createOrder({
        items: [{ productId: p.productId, variantId: p.variantId, nameSnapshot: name, quantity: qty, unitPrice: price, lineTotal: qty * price }],
        subtotal: qty * price, discountTotal: 0, taxTotal: 0, total: qty * price, paymentMethod: 'Cash',
        payments: [{ method: 'cash', amount: qty * price }],
      });
    await sell(costed, 'Costed', 2, 5);
    await sell(bare, 'Bare', 1, 7);
    const rows = await h.adapter.getMarginRows({ from: 0, to: Date.now() + 60_000 });
    expect(rows.find((r) => r.name === 'Costed')).toMatchObject({ quantity: 2, revenueCents: 1000, costedQuantity: 2, costedRevenueCents: 1000, costCents: 600 });
    expect(rows.find((r) => r.name === 'Bare')).toMatchObject({ revenueCents: 700, costedQuantity: 0, costedRevenueCents: 0, costCents: 0 });
  });
});

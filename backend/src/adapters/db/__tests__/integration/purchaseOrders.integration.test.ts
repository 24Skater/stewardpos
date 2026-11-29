import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { connect, cleanup, tag, type Harness } from './harness';
import { ConflictError } from '../../../../utils/errors';

/**
 * Purchase orders against a real Postgres. The point is concurrency: a receive locks the PO row
 * (FOR UPDATE) before reading qty_received, so parallel receives queue and can never take a line past
 * what was ordered, and the stock add rides in the same transaction. The database is shared, so
 * numbers are asserted relative to each other and rows are found by the ids this file created.
 */
let h: Harness;
const mark = tag();
const poIds: string[] = [];
const vendorIds: string[] = [];
let productId: string;
let variantId: string;

beforeAll(async () => {
  h = await connect();
  const product = await h.adapter.createProduct({
    name: `${mark} Tea`, description: mark, category: `${mark}Drinks`, basePrice: 5, variants: [],
  });
  productId = String(product!.id);
  variantId = String((await h.adapter.createVariant(productId, { sku: `${mark}-T`, stock: 10 }))!.id);
}, 30_000);

afterAll(async () => {
  await h.query(
    "DELETE FROM outbox_events WHERE payload->>'id' = ANY($1::text[])", [poIds]
  );
  await h.query('DELETE FROM purchase_order_lines WHERE po_id = ANY($1::uuid[])', [poIds]);
  await h.query('DELETE FROM purchase_orders WHERE id = ANY($1::uuid[])', [poIds]);
  await h.query('DELETE FROM vendors WHERE id = ANY($1::uuid[])', [vendorIds]);
  await cleanup(h, mark);
  await h.close();
});

async function vendor(): Promise<string> {
  const v = await h.adapter.createVendor({ name: `${mark} Vendor` });
  vendorIds.push(v.id);
  return v.id;
}

async function sentOrder(qty: number, costCents = 200) {
  const po = await h.adapter.createPurchaseOrder({
    vendorId: await vendor(), expectedAt: '2026-03-01', notes: null, actorId: null, nowMs: Date.now(),
    lines: [{ productId, qtyOrdered: qty, unitCostCents: costCents }],
  });
  poIds.push(po.id);
  return h.adapter.transitionPurchaseOrder(po.id, 'sent');
}

const stock = async (): Promise<{ stock: number; cost: number | null }> => {
  const r = await h.query('SELECT stock, unit_cost_cents FROM product_variants WHERE id = $1', [variantId]);
  return { stock: Number(r.rows[0].stock), cost: r.rows[0].unit_cost_cents === null ? null : Number(r.rows[0].unit_cost_cents) };
};

describe('purchase orders (Postgres)', () => {
  it('numbers concurrent creations as a contiguous run', async () => {
    const v = await vendor();
    const made = await Promise.all(
      Array.from({ length: 6 }, () =>
        h.adapter.createPurchaseOrder({
          vendorId: v, expectedAt: null, notes: null, actorId: null, nowMs: Date.now(),
          lines: [{ productId, qtyOrdered: 1, unitCostCents: 100 }],
        })
      )
    );
    poIds.push(...made.map((p) => p.id));
    const numbers = made.map((p) => p.number).sort((a, b) => a - b);
    expect(numbers[numbers.length - 1] - numbers[0]).toBe(made.length - 1);
    expect(new Set(numbers).size).toBe(made.length);
    expect(made[0].lines[0].variantId).toBe(variantId);
  });

  it('receives partly then fully, adding stock and setting cost, with one received event', async () => {
    const before = await stock();
    const po = await sentOrder(10);
    const lineId = po.lines[0].id;
    const part = await h.adapter.receivePurchaseOrder(po.id, [{ lineId, qty: 4, unitCostCents: 250 }]);
    expect(part.purchaseOrder.status).toBe('partly_received');
    expect(await stock()).toEqual({ stock: before.stock + 4, cost: 250 });

    const rest = await h.adapter.receivePurchaseOrder(po.id, [{ lineId, qty: 6 }]);
    expect(rest).toMatchObject({ receivedInFull: true, purchaseOrder: { status: 'received' } });
    expect(await stock()).toEqual({ stock: before.stock + 10, cost: 200 });

    const events = await h.query("SELECT 1 FROM outbox_events WHERE event_type = 'purchase_order.received' AND payload->>'id' = $1", [po.id]);
    expect(events.rows).toHaveLength(1);
    await expect(h.adapter.receivePurchaseOrder(po.id, [{ lineId, qty: 1 }])).rejects.toBeInstanceOf(ConflictError);
  });

  it('cannot over-receive when receives race: exactly the ordered quantity lands', async () => {
    const before = await stock();
    const po = await sentOrder(10);
    const lineId = po.lines[0].id;
    const settled = await Promise.allSettled(
      Array.from({ length: 5 }, () => h.adapter.receivePurchaseOrder(po.id, [{ lineId, qty: 4 }]))
    );
    const ok = settled.filter((s) => s.status === 'fulfilled').length;
    const refused = settled.filter((s) => s.status === 'rejected');
    expect(ok).toBe(2);
    expect(refused).toHaveLength(3);
    for (const r of refused) expect((r as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError);

    const line = await h.query('SELECT qty_received FROM purchase_order_lines WHERE id = $1', [lineId]);
    expect(Number(line.rows[0].qty_received)).toBe(8);
    expect((await stock()).stock).toBe(before.stock + 8);
    expect((await h.adapter.getPurchaseOrder(po.id))?.status).toBe('partly_received');
  });

  it('refuses to receive a cancelled order and leaves stock alone', async () => {
    const before = await stock();
    const po = await sentOrder(3);
    await h.adapter.transitionPurchaseOrder(po.id, 'cancelled');
    await expect(h.adapter.receivePurchaseOrder(po.id, [{ lineId: po.lines[0].id, qty: 1 }])).rejects.toBeInstanceOf(ConflictError);
    expect(await stock()).toEqual(before);
  });

  it("lists by status and vendor and replaces a draft's lines", async () => {
    const po = await sentOrder(1);
    const listed = await h.adapter.listPurchaseOrders({ status: 'sent', vendorId: po.vendorId }, 10, 0);
    expect(listed.purchaseOrders.map((p) => p.id)).toEqual([po.id]);
    expect(listed.total).toBe(1);
    const edited = await h.adapter.createPurchaseOrder({
      vendorId: po.vendorId, expectedAt: null, notes: null, actorId: null, nowMs: Date.now(),
      lines: [{ productId, qtyOrdered: 2, unitCostCents: 100 }],
    });
    poIds.push(edited.id);
    const patched = await h.adapter.updatePurchaseOrder(edited.id, { notes: 'rush', lines: [{ productId, qtyOrdered: 3, unitCostCents: 100 }] });
    expect(patched).toMatchObject({ notes: 'rush', totalCents: 300 });
  });
});

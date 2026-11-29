import { describe, it, expect } from 'vitest';
import {
  assertAction,
  assertEditable,
  lastVendorsFromRows,
  marginRowFromRow,
  planReceive,
  poDisplayNumber,
  purchaseOrderEventPayload,
  purchaseOrderFromRow,
  purchaseOrderLineFromRow,
  resolveLineVariant,
  vendorFromRow,
  withLines,
  type PoStatus,
  type PurchaseOrder,
  type PurchaseOrderLine,
} from '../purchaseOrders';

/** The rules both adapters apply while they hold the PO's row lock. Pure, so they run everywhere. */
const po = (status: PoStatus): PurchaseOrder => ({
  id: 'p1', number: 7, displayNumber: 'PO-000007', vendorId: 'v1', vendorName: 'Acme', status,
  expectedAt: null, notes: null, createdAt: 1,
});

const line = (id: string, qtyOrdered: number, qtyReceived = 0, unitCostCents = 250): PurchaseOrderLine => ({
  id, position: 1, productId: 'pr', variantId: `var-${id}`, qtyOrdered, qtyReceived, unitCostCents,
  externalSource: null, externalId: null, productName: 'Widget', sku: null,
});

describe('row mappers', () => {
  it('turns BIGINT strings into numbers and pads the display number', () => {
    const mapped = purchaseOrderFromRow({
      id: 'p1', number: '12', vendor_id: 'v1', vendor_name: 'Acme', status: 'draft', expected_at: '2026-02-01',
      notes: null, created_at: new Date(5),
    });
    expect(mapped).toMatchObject({ number: 12, displayNumber: 'PO-000012', expectedAt: '2026-02-01', createdAt: 5 });
    expect(poDisplayNumber(3)).toBe('PO-000003');
    expect(
      purchaseOrderLineFromRow({ id: 'l', position: 1, product_id: 'p', variant_id: null, qty_ordered: 3, qty_received: '1', unit_cost_cents: '199' })
    ).toMatchObject({ qtyOrdered: 3, qtyReceived: 1, unitCostCents: 199, variantId: null, externalId: null, productName: null, sku: null });
    expect(vendorFromRow({ id: 'v', name: 'Acme' })).toEqual({
      id: 'v', name: 'Acme', email: null, phone: null, externalSource: null, externalId: null,
    });
  });

  it('totals ordered quantity times cost and builds an event payload of ids and cents', () => {
    const detail = withLines(po('sent'), [line('a', 2, 0, 150), line('b', 1, 0, 1000)]);
    expect(detail.totalCents).toBe(1300);
    expect(purchaseOrderEventPayload(detail)).toMatchObject({ number: 'PO-000007', totalCents: 1300, lines: [{ qtyOrdered: 2 }, { qtyOrdered: 1 }] });
  });
});

describe('resolveLineVariant', () => {
  it('uses the only variant, accepts a matching one, and refuses a guess', () => {
    expect(resolveLineVariant(['v1'], null)).toBe('v1');
    expect(resolveLineVariant(['v1', 'v2'], 'v2')).toBe('v2');
    expect(() => resolveLineVariant(['v1', 'v2'], undefined)).toThrow('needs a variantId');
    expect(() => resolveLineVariant(['v1'], 'other')).toThrow('does not belong');
    expect(() => resolveLineVariant([], null)).toThrow('does not exist');
  });
});

describe('status rules', () => {
  it('edits only drafts', () => {
    expect(() => assertEditable(po('draft'))).not.toThrow();
    expect(() => assertEditable(po('sent'))).toThrow('Only a draft');
  });

  it('allows send from draft, cancel before any receive, close after sending', () => {
    expect(() => assertAction(po('draft'), 'sent')).not.toThrow();
    expect(() => assertAction(po('sent'), 'sent')).toThrow('cannot become sent');
    expect(() => assertAction(po('sent'), 'cancelled')).not.toThrow();
    expect(() => assertAction(po('partly_received'), 'cancelled')).toThrow('cannot become cancelled');
    expect(() => assertAction(po('partly_received'), 'closed')).not.toThrow();
    expect(() => assertAction(po('draft'), 'closed')).toThrow();
    expect(() => assertAction(po('cancelled'), 'closed')).toThrow();
  });
});

describe('planReceive', () => {
  const lines = [line('a', 10), line('b', 5, 5), line('c', 4, 1)];

  it('moves to partly_received while any line is short and defaults the cost to the line cost', () => {
    const plan = planReceive(po('sent'), lines, [{ lineId: 'a', qty: 4 }, { lineId: 'c', qty: 1, unitCostCents: 300 }]);
    expect(plan.status).toBe('partly_received');
    expect(plan.items.map((i) => [i.line.id, i.qty, i.unitCostCents])).toEqual([['a', 4, 250], ['c', 1, 300]]);
  });

  it('moves to received when every line is complete after this receive', () => {
    expect(planReceive(po('partly_received'), lines, [{ lineId: 'a', qty: 10 }, { lineId: 'c', qty: 3 }]).status).toBe('received');
  });

  it('refuses over-receiving, including against earlier receives', () => {
    expect(() => planReceive(po('sent'), lines, [{ lineId: 'a', qty: 11 }])).toThrow('more than was ordered');
    expect(() => planReceive(po('sent'), lines, [{ lineId: 'c', qty: 4 }])).toThrow('more than was ordered');
    expect(() => planReceive(po('sent'), lines, [{ lineId: 'b', qty: 1 }])).toThrow('more than was ordered');
  });

  it('refuses a cancelled, closed, draft or received order', () => {
    for (const status of ['cancelled', 'closed', 'draft', 'received'] as PoStatus[]) {
      expect(() => planReceive(po(status), lines, [{ lineId: 'a', qty: 1 }])).toThrow('cannot receive stock');
    }
  });

  it('refuses a foreign or repeated line', () => {
    expect(() => planReceive(po('sent'), lines, [{ lineId: 'zzz', qty: 1 }])).toThrow('does not belong');
    expect(() => planReceive(po('sent'), lines, [{ lineId: 'a', qty: 1 }, { lineId: 'a', qty: 1 }])).toThrow('only once');
  });
});

describe('lastVendorsFromRows and marginRowFromRow', () => {
  it('keeps the first (newest) row per variant', () => {
    const rows = [
      { variant_id: 'a', vendor_id: 'v2', vendor_name: 'New', unit_cost_cents: '200' },
      { variant_id: 'a', vendor_id: 'v1', vendor_name: 'Old', unit_cost_cents: 100 },
      { variant_id: 'b', vendor_id: 'v1', vendor_name: 'Old', unit_cost_cents: 5 },
    ];
    expect(lastVendorsFromRows(rows)).toEqual([
      { variantId: 'a', vendorId: 'v2', vendorName: 'New', unitCostCents: 200 },
      { variantId: 'b', vendorId: 'v1', vendorName: 'Old', unitCostCents: 5 },
    ]);
  });

  it('reads margin sums that Postgres returns as strings, and null sums as zero', () => {
    expect(marginRowFromRow({ product_id: 'p', name: 'Beans', quantity: '3', revenue_cents: '900', costed_quantity: '2', costed_revenue_cents: '600', cost_cents: '400' }))
      .toEqual({ productId: 'p', name: 'Beans', quantity: 3, revenueCents: 900, costedQuantity: 2, costedRevenueCents: 600, costCents: 400 });
    expect(marginRowFromRow({ product_id: 'p', name: 'Beans' })).toMatchObject({ quantity: 0, revenueCents: 0, costCents: 0 });
  });
});

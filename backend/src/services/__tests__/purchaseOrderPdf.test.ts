import { describe, it, expect } from 'vitest';
import { purchaseOrderPdfData, renderDocumentPdf } from '../documentPdf';
import type { PurchaseOrderDetail } from '../../adapters/db/purchaseOrders';

const PO: PurchaseOrderDetail = {
  id: 'po1', number: 19, displayNumber: 'PO-000019', vendorId: 'v1', vendorName: 'Acme Supply', status: 'sent',
  expectedAt: '2026-03-01', notes: 'Dock B', createdAt: Date.parse('2026-02-01T00:00:00Z'), totalCents: 1250,
  lines: [
    { id: 'l1', position: 1, productId: 'p', variantId: 'v', qtyOrdered: 5, qtyReceived: 0, unitCostCents: 250, externalSource: null, externalId: null, productName: 'Widget', sku: 'W-1' },
    { id: 'l2', position: 2, productId: 'q', variantId: null, qtyOrdered: 0, qtyReceived: 0, unitCostCents: 0, externalSource: null, externalId: null, productName: null, sku: null },
  ],
};

describe('purchaseOrderPdfData', () => {
  it('maps lines at cost, with no tax, and the vendor as supplier', () => {
    const data = purchaseOrderPdfData(PO, { id: 'v1', name: 'Acme Supply', email: 'a@x.com', phone: null, externalSource: null, externalId: null });
    expect(data).toMatchObject({
      kind: 'purchase_order', number: 'PO-000019', taxLines: [], totalCents: 1250, notes: 'Dock B',
      party: { label: 'Supplier', name: 'Acme Supply', lines: ['a@x.com'] },
      dates: [{ label: 'Ordered', value: '2026-02-01' }, { label: 'Expected', value: '2026-03-01' }],
    });
    expect(data.lines.map((l) => [l.description, l.totalCents])).toEqual([['Widget (W-1)', 1250], ['Product', 0]]);
  });

  it('omits the expected date and vendor contacts when unknown, and renders a PDF titled for the order', async () => {
    const data = purchaseOrderPdfData({ ...PO, expectedAt: null }, null);
    expect(data.dates).toHaveLength(1);
    expect(data.party.lines).toEqual([]);
    const text = (await renderDocumentPdf(data, { storeName: 'Bench Co', addressLines: [] })).toString('latin1');
    expect(text.startsWith('%PDF')).toBe(true);
    expect(text).toContain('PURCHASE ORDER');
  });
});

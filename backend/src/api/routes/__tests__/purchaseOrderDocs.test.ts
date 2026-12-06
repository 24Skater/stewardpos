import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

/**
 * Purchase order PDF, email and suggestions, and the margin report route, adapter and mailer mocked.
 * Proven: a real PDF named for the PO, the email goes to the vendor and is audited, a vendor without an
 * address is a 422, a cancelled order is refused, and the permission gates hold.
 */
const getUserByEmail = vi.fn();
const getPurchaseOrder = vi.fn();
const getVendor = vi.fn();
const getSettings = vi.fn();
const getMessageTemplates = vi.fn();
const getLowStockVariants = vi.fn();
const getLastPoVendors = vi.fn();
const getMarginRows = vi.fn();
const createAuditLog = vi.fn();
const sendEmail = vi.fn();

vi.mock('../../../services/database', () => ({
  default: {
    getAdapter: () => ({
      listLocationTimezones: async () => [], getUserByEmail, getPurchaseOrder, getVendor, getSettings, getMessageTemplates, getLowStockVariants,
      getLastPoVendors, getMarginRows, createAuditLog,
    }),
  },
}));
vi.mock('../../../services/email', () => ({ sendEmail }));

const { default: config } = await import('../../../config');
const { default: app } = await import('../../../app');

const ID = '11111111-1111-4111-8111-111111111111';
const PO = {
  id: ID, number: 7, displayNumber: 'PO-000007', vendorId: ID, vendorName: 'Acme', status: 'sent', expectedAt: null, notes: null,
  createdAt: 1_767_225_600_000, totalCents: 2500,
  lines: [{ id: 'l1', position: 1, productId: 'p', variantId: 'v', qtyOrdered: 10, qtyReceived: 0, unitCostCents: 250, externalSource: null, externalId: null, productName: 'Widget', sku: 'W-1' }],
};
const VENDOR = { id: ID, name: 'Acme', email: 'orders@acme.test', phone: null, externalSource: null, externalId: null };

const auth = (permissions: Record<string, unknown> = { inventory: { read: true, write: true }, reports: { read: true } }) => {
  getUserByEmail.mockResolvedValue({
    id: 'u1', email: 'admin@example.com', status: 'active', orgId: '00000000-0000-0000-0000-000000000001', roleIds: ['r1'],
    roles: [{ id: 'r1', name: 'Buyer', systemRole: 'standard', permissions }],
  });
  return { Authorization: `Bearer ${jwt.sign({ id: 'u1', email: 'admin@example.com', roleIds: ['r1'] }, config.jwt.secret, { expiresIn: '1h' })}` };
};

beforeEach(() => {
  vi.resetAllMocks();
  getPurchaseOrder.mockResolvedValue(PO);
  getVendor.mockResolvedValue(VENDOR);
  getSettings.mockResolvedValue({ storeName: 'Bench Co' });
  getMessageTemplates.mockResolvedValue([]);
  createAuditLog.mockResolvedValue(undefined);
  sendEmail.mockResolvedValue({ status: 'sent', detail: 'ok' });
});

describe('GET /api/purchase-orders/:id/pdf', () => {
  it('returns a PDF attachment named for the PO number', async () => {
    const res = await request(app).get(`/api/purchase-orders/${ID}/pdf`).set(auth()).buffer().parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/pdf');
    expect(res.headers['content-disposition']).toBe('attachment; filename="PO-000007.pdf"');
    expect((res.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
  });

  it('is a 404 for a missing order and a 403 without inventory read', async () => {
    getPurchaseOrder.mockResolvedValue(null);
    expect((await request(app).get(`/api/purchase-orders/${ID}/pdf`).set(auth())).status).toBe(404);
    expect((await request(app).get(`/api/purchase-orders/${ID}/pdf`).set(auth({ services: { read: true } }))).status).toBe(403);
  });
});

describe('POST /api/purchase-orders/:id/email', () => {
  const send = (permissions?: Record<string, unknown>) => request(app).post(`/api/purchase-orders/${ID}/email`).set(auth(permissions));

  it('emails the PDF to the vendor and audits it, leaving the status alone', async () => {
    const res = await send();
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ emailStatus: 'sent' });
    const message = sendEmail.mock.calls[0][0];
    expect(message).toMatchObject({ to: 'orders@acme.test', template: 'purchase_order', subject: 'Purchase order PO-000007' });
    expect(message.attachments[0]).toMatchObject({ filename: 'PO-000007.pdf', contentType: 'application/pdf' });
    expect(createAuditLog).toHaveBeenCalledWith(expect.objectContaining({ entity: 'purchase_order', entityId: ID }));
  });

  it('reports suppressed when the template is switched off', async () => {
    getMessageTemplates.mockResolvedValue([{ key: 'purchase_order', channel: 'email', subject: 's', body: 'b', enabled: false }]);
    expect((await send()).body.data.emailStatus).toBe('suppressed');
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it.each([
    ['a vendor without an email', () => getVendor.mockResolvedValue({ ...VENDOR, email: ' ' }), 422],
    ['a missing vendor record', () => getVendor.mockResolvedValue(null), 422],
    ['a cancelled order', () => getPurchaseOrder.mockResolvedValue({ ...PO, status: 'cancelled' }), 409],
    ['a missing order', () => getPurchaseOrder.mockResolvedValue(null), 404],
  ])('refuses %s', async (_name, arrange, status) => {
    arrange();
    expect((await send()).status).toBe(status);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('needs inventory write', async () => {
    expect((await send({ inventory: { read: true } })).status).toBe(403);
  });
});

describe('GET /api/purchase-orders/suggested', () => {
  it('groups low-stock variants by the vendor they were last ordered from', async () => {
    getSettings.mockResolvedValue({ config: { lowStockThreshold: 5 } });
    getLowStockVariants.mockResolvedValue([{ id: 'v', productId: 'p', productName: 'Widget', sku: 'W-1', stock: 1, threshold: 5 }]);
    getLastPoVendors.mockResolvedValue([{ variantId: 'v', vendorId: ID, vendorName: 'Acme', unitCostCents: 250 }]);
    const res = await request(app).get('/api/purchase-orders/suggested').set(auth());
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([
      { vendorId: ID, vendorName: 'Acme', lines: [{ productId: 'p', variantId: 'v', productName: 'Widget', sku: 'W-1', stock: 1, threshold: 5, qtyOrdered: 9, unitCostCents: 250 }] },
    ]);
  });
});

describe('GET /api/reports/margin-by-product', () => {
  it('returns margin with unknown cost left out of the totals', async () => {
    getMarginRows.mockResolvedValue([
      { productId: 'p', name: 'A', quantity: 2, revenueCents: 1000, costedQuantity: 2, costedRevenueCents: 1000, costCents: 400 },
      { productId: 'q', name: 'B', quantity: 1, revenueCents: 500, costedQuantity: 0, costedRevenueCents: 0, costCents: 0 },
    ]);
    const res = await request(app).get('/api/reports/margin-by-product?from=2026-01-01&to=2026-01-31').set(auth());
    expect(res.status).toBe(200);
    expect(res.body.data.totals).toMatchObject({ margin: 6, marginPercent: 60, productsWithoutCost: 1 });
    expect(res.body.data.products[1]).toMatchObject({ hasCost: false, margin: null });
  });

  it('needs reports read', async () => {
    expect((await request(app).get('/api/reports/margin-by-product').set(auth({ inventory: { read: true } }))).status).toBe(403);
  });
});

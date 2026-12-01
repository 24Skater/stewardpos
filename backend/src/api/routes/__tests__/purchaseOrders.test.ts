import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { ConflictError } from '../../../utils/errors';

/**
 * Vendor and purchase order routes and service, with the adapter mocked. Locking, numbering and the
 * stock add are proven against real databases in the sqlite and integration suites; here: requests
 * are validated, the permission gate holds, costs go out in dollars, writes are audited.
 */
const getUserByEmail = vi.fn();
const listVendors = vi.fn();
const createVendor = vi.fn();
const updateVendor = vi.fn();
const createPurchaseOrder = vi.fn();
const getPurchaseOrder = vi.fn();
const listPurchaseOrders = vi.fn();
const updatePurchaseOrder = vi.fn();
const transitionPurchaseOrder = vi.fn();
const receivePurchaseOrder = vi.fn();
const createAuditLog = vi.fn();

vi.mock('../../../services/database', () => ({
  default: {
    getAdapter: () => ({
      getUserByEmail, listVendors, createVendor, updateVendor, createPurchaseOrder, getPurchaseOrder,
      listPurchaseOrders, updatePurchaseOrder, transitionPurchaseOrder, receivePurchaseOrder, createAuditLog,
    }),
  },
}));

const { default: config } = await import('../../../config');
const { default: app } = await import('../../../app');

const ID = '11111111-1111-4111-8111-111111111111';
const PRODUCT = '22222222-2222-4222-8222-222222222222';
const LINE = '33333333-3333-4333-8333-333333333333';

const PO = {
  id: ID, number: 7, displayNumber: 'PO-000007', vendorId: ID, vendorName: 'Acme', status: 'draft' as const,
  expectedAt: '2026-02-01', notes: null, createdAt: 1,
};
const DETAIL = {
  ...PO,
  totalCents: 2500,
  lines: [{
    id: LINE, position: 1, productId: PRODUCT, variantId: 'var1', qtyOrdered: 10, qtyReceived: 0, unitCostCents: 250,
    externalSource: null, externalId: null,
  }],
};

const token = () => jwt.sign({ id: 'u1', email: 'admin@example.com', roleIds: ['r1'] }, config.jwt.secret, { expiresIn: '1h' });
const auth = () => ({ Authorization: `Bearer ${token()}` });
const actor = (permissions: Record<string, unknown>) => ({
  id: 'u1', email: 'admin@example.com', status: 'active', orgId: '00000000-0000-0000-0000-000000000001', roleIds: ['r1'],
  roles: [{ id: 'r1', name: 'Buyer', systemRole: 'standard', permissions }],
});

beforeEach(() => {
  vi.clearAllMocks();
  getUserByEmail.mockResolvedValue(actor({ inventory: { read: true, write: true } }));
  listVendors.mockResolvedValue([{ id: ID, name: 'Acme', email: null, phone: null, externalSource: null, externalId: null }]);
  createVendor.mockImplementation(async (v) => ({ id: ID, email: null, phone: null, externalSource: null, externalId: null, ...v }));
  updateVendor.mockResolvedValue({ id: ID, name: 'Acme 2', email: null, phone: null, externalSource: null, externalId: null });
  createPurchaseOrder.mockResolvedValue(DETAIL);
  getPurchaseOrder.mockResolvedValue(DETAIL);
  listPurchaseOrders.mockResolvedValue({ purchaseOrders: [PO], total: 1 });
  updatePurchaseOrder.mockResolvedValue(DETAIL);
  transitionPurchaseOrder.mockResolvedValue({ ...DETAIL, status: 'sent' });
  receivePurchaseOrder.mockResolvedValue({ purchaseOrder: { ...DETAIL, status: 'partly_received' }, receivedInFull: false });
  createAuditLog.mockResolvedValue({});
});

describe('permissions', () => {
  it('needs inventory.read to read and inventory.write to change anything', async () => {
    getUserByEmail.mockResolvedValue(actor({ inventory: { read: true, write: false } }));
    expect((await request(app).get('/api/purchase-orders').set(auth())).status).toBe(200);
    expect((await request(app).get('/api/vendors').set(auth())).status).toBe(200);
    expect((await request(app).post('/api/vendors').set(auth()).send({ name: 'X' })).status).toBe(403);
    expect((await request(app).post(`/api/purchase-orders/${ID}/receive`).set(auth()).send({ lines: [{ lineId: LINE, qty: 1 }] })).status).toBe(403);
    expect((await request(app).post(`/api/purchase-orders/${ID}/send`).set(auth())).status).toBe(403);

    getUserByEmail.mockResolvedValue(actor({}));
    expect((await request(app).get('/api/purchase-orders').set(auth())).status).toBe(403);
    expect((await request(app).get('/api/purchase-orders')).status).toBe(401);
  });
});

describe('vendors', () => {
  it('lists, creates with validation, and patches', async () => {
    expect((await request(app).get('/api/vendors').set(auth())).body.data[0].name).toBe('Acme');
    const created = await request(app).post('/api/vendors').set(auth()).send({ name: ' Acme ', email: 'a@b.co' });
    expect(created.status).toBe(201);
    expect(createVendor).toHaveBeenCalledWith({ name: 'Acme', email: 'a@b.co' });
    expect((await request(app).post('/api/vendors').set(auth()).send({ name: '' })).status).toBe(400);
    expect((await request(app).post('/api/vendors').set(auth()).send({ name: 'X', email: 'nope' })).status).toBe(400);

    expect((await request(app).patch(`/api/vendors/${ID}`).set(auth()).send({ phone: '555' })).status).toBe(200);
    expect(updateVendor).toHaveBeenCalledWith(ID, { phone: '555' });
    updateVendor.mockResolvedValueOnce(null);
    expect((await request(app).patch(`/api/vendors/${ID}`).set(auth()).send({ phone: '555' })).status).toBe(404);
    expect(createAuditLog).toHaveBeenCalled();
  });
});

describe('purchase orders', () => {
  it('lists with paging meta and filters, and rejects a bad status', async () => {
    const res = await request(app).get('/api/purchase-orders?status=sent&limit=10').set(auth());
    expect(listPurchaseOrders).toHaveBeenCalledWith({ status: 'sent' }, 10, 0);
    expect(res.body.data[0]).toMatchObject({ displayNumber: 'PO-000007', vendorName: 'Acme' });
    expect(res.body.meta).toEqual({ total: 1, limit: 10, offset: 0, hasMore: false });
    expect((await request(app).get('/api/purchase-orders?status=bogus').set(auth())).status).toBe(400);
  });

  it('returns detail in dollars and 404s a missing order', async () => {
    const res = await request(app).get(`/api/purchase-orders/${ID}`).set(auth());
    expect(res.body.data).toMatchObject({ total: 25 });
    expect(res.body.data.lines[0]).toMatchObject({ unitCost: 2.5, lineTotal: 25, qtyOrdered: 10 });
    getPurchaseOrder.mockResolvedValueOnce(null);
    expect((await request(app).get(`/api/purchase-orders/${ID}`).set(auth())).status).toBe(404);
    expect((await request(app).get('/api/purchase-orders/nope').set(auth())).status).toBe(400);
  });

  it('creates a draft from cents and refuses an empty or malformed body', async () => {
    const body = { vendorId: ID, lines: [{ productId: PRODUCT, qtyOrdered: 10, unitCostCents: 250 }] };
    const res = await request(app).post('/api/purchase-orders').set(auth()).send(body);
    expect(res.status).toBe(201);
    expect(createPurchaseOrder).toHaveBeenCalledWith(expect.objectContaining({ vendorId: ID, expectedAt: null, notes: null, actorId: 'u1' }));
    expect(createAuditLog).toHaveBeenCalled();
    for (const bad of [
      { ...body, lines: [] },
      { ...body, lines: [{ productId: PRODUCT, qtyOrdered: 0, unitCostCents: 1 }] },
      { ...body, lines: [{ productId: PRODUCT, qtyOrdered: 1, unitCostCents: 1.5 }] },
      { ...body, expectedAt: '01/02/2026' },
    ]) {
      expect((await request(app).post('/api/purchase-orders').set(auth()).send(bad)).status).toBe(400);
    }
  });

  it('edits a draft and surfaces a refusal as 409', async () => {
    expect((await request(app).patch(`/api/purchase-orders/${ID}`).set(auth()).send({ notes: 'rush' })).status).toBe(200);
    expect(updatePurchaseOrder).toHaveBeenCalledWith(ID, { notes: 'rush' });
    updatePurchaseOrder.mockRejectedValueOnce(new ConflictError('Only a draft purchase order can be edited', 'PO_NOT_DRAFT'));
    expect((await request(app).patch(`/api/purchase-orders/${ID}`).set(auth()).send({ notes: 'x' })).status).toBe(409);
  });

  it('sends, cancels and closes through one transition', async () => {
    for (const [path, action] of [['send', 'sent'], ['cancel', 'cancelled'], ['close', 'closed']]) {
      const res = await request(app).post(`/api/purchase-orders/${ID}/${path}`).set(auth());
      expect(res.status).toBe(200);
      expect(transitionPurchaseOrder).toHaveBeenLastCalledWith(ID, action);
    }
    transitionPurchaseOrder.mockRejectedValueOnce(new ConflictError('nope', 'PO_BAD_STATUS'));
    expect((await request(app).post(`/api/purchase-orders/${ID}/cancel`).set(auth())).status).toBe(409);
  });

  it('receives lines and reports whether the order is complete', async () => {
    const res = await request(app)
      .post(`/api/purchase-orders/${ID}/receive`)
      .set(auth())
      .send({ lines: [{ lineId: LINE, qty: 4, unitCostCents: 260 }] });
    expect(res.status).toBe(200);
    expect(receivePurchaseOrder).toHaveBeenCalledWith(ID, [{ lineId: LINE, qty: 4, unitCostCents: 260 }]);
    expect(res.body.data).toMatchObject({ status: 'partly_received', receivedInFull: false });

    receivePurchaseOrder.mockRejectedValueOnce(new ConflictError('Cannot receive more than was ordered', 'PO_OVER_RECEIVE'));
    expect((await request(app).post(`/api/purchase-orders/${ID}/receive`).set(auth()).send({ lines: [{ lineId: LINE, qty: 99 }] })).status).toBe(409);
    expect((await request(app).post(`/api/purchase-orders/${ID}/receive`).set(auth()).send({ lines: [{ lineId: LINE, qty: 0 }] })).status).toBe(400);
    expect((await request(app).post(`/api/purchase-orders/${ID}/receive`).set(auth()).send({ lines: [] })).status).toBe(400);
  });
});

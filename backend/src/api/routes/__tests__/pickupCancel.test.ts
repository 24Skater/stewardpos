import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

/** POST /api/pickup/orders/:id/cancel: permission, audit and error mapping; the money logic is in services/__tests__/pickupCancel.test.ts. */
const getUserByEmail = vi.fn();
const getSettings = vi.fn();
const createAuditLog = vi.fn();
const getOrderById = vi.fn();
const cancelPickupOrder = vi.fn();

vi.mock('../../../services/database', () => ({
  default: { getAdapter: () => ({ getUserByEmail, getSettings, createAuditLog, getOrderById }) },
}));
vi.mock('../../../services/pickupCancel', () => ({ cancelPickupOrder: (...a: unknown[]) => cancelPickupOrder(...a) }));

const { default: config } = await import('../../../config');
const { DEFAULT_ORG_ID } = await import('../../middleware/auth');
const { ConflictError } = await import('../../../utils/errors');
const { TerminalUnavailableError } = await import('../../../terminal/errors');
const { default: app } = await import('../../../app');

const token = jwt.sign({ id: 'u1', email: 'a@example.com', roleIds: ['r1'] }, config.jwt.secret, { expiresIn: '1h' });
const actor = (systemRole: string, permissions: Record<string, unknown> = {}) => ({
  id: 'u1', email: 'a@example.com', status: 'active', orgId: DEFAULT_ORG_ID, roleIds: ['r1'], roles: [{ id: 'r1', name: 'Role', systemRole, permissions }],
});
const cancel = () => request(app).post('/api/pickup/orders/o1/cancel').set({ Authorization: `Bearer ${token}` });

beforeEach(() => {
  vi.clearAllMocks();
  getUserByEmail.mockResolvedValue(actor('admin'));
  getSettings.mockResolvedValue({ features: { pickup: true } });
  getOrderById.mockResolvedValue({ id: 'o1', fulfillmentStatus: 'READY' });
  cancelPickupOrder.mockResolvedValue({ order: { id: 'o1', fulfillmentStatus: 'CANCELED' }, alreadyCancelled: false, refund: 'store', refundedCents: 1000 });
});

describe('POST /api/pickup/orders/:id/cancel', () => {
  it('cancels, returns the refund and audits it as a refund', async () => {
    const res = await cancel();
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id: 'o1', fulfillmentStatus: 'CANCELED', refund: 'store', refundedCents: 1000, alreadyCancelled: false });
    expect(cancelPickupOrder).toHaveBeenCalledWith(expect.anything(), 'o1', 'u1');
    expect(createAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'refund', entity: 'order' }));
  });

  it('audits a cancel that moved no money as an update, and a repeat not at all', async () => {
    cancelPickupOrder.mockResolvedValueOnce({ order: { id: 'o1' }, alreadyCancelled: false, refund: 'none', refundedCents: 0 });
    await cancel();
    expect(createAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'update' }));
    createAuditLog.mockClear();
    cancelPickupOrder.mockResolvedValueOnce({ order: { id: 'o1' }, alreadyCancelled: true, refund: 'none', refundedCents: 0 });
    expect((await cancel()).status).toBe(200);
    expect(createAuditLog).not.toHaveBeenCalled();
  });

  it('needs returns.write, like returns do', async () => {
    getUserByEmail.mockResolvedValue(actor('custom', { orders: { write: true } }));
    expect((await cancel()).status).toBe(403);
    expect(cancelPickupOrder).not.toHaveBeenCalled();
  });

  it('is 404 while pickup is off or for an order that is not a pickup order', async () => {
    getSettings.mockResolvedValue({ features: {} });
    expect((await cancel()).status).toBe(404);
    getSettings.mockResolvedValue({ features: { pickup: true } });
    getOrderById.mockResolvedValue({ id: 'o1', fulfillmentStatus: null });
    expect((await cancel()).status).toBe(404);
  });

  it('passes a conflict through and reports an unreachable terminal as 502', async () => {
    cancelPickupOrder.mockRejectedValueOnce(new ConflictError('An order that is PICKED_UP cannot be cancelled'));
    expect((await cancel()).status).toBe(409);
    cancelPickupOrder.mockRejectedValueOnce(new TerminalUnavailableError('offline', 'reader offline', true));
    expect((await cancel()).status).toBe(502);
  });
});

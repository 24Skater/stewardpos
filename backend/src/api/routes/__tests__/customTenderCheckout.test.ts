import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

/**
 * A sale paid with one of the shop's own payment types (T-68) through `POST /api/orders`: the type is looked
 * up server-side, its reference rule enforced, a disabled type refused live but honoured from an offline queue,
 * and another org's type (which row-level security hides, so the lookup finds nothing) refused.
 */
const getUserByEmail = vi.fn();
const getProductById = vi.fn();
const getSettings = vi.fn();
const createOrder = vi.fn();
const createAuditLog = vi.fn();
const getOrderByIdempotencyKey = vi.fn();
const getRegisterById = vi.fn();
const getRegisters = vi.fn();
const getOpenDrawerSession = vi.fn();
const getOpenShiftForRegister = vi.fn();
const getTenderType = vi.fn();

vi.mock('../../../services/database', () => ({
  default: {
    getAdapter: () => ({
      getUserByEmail,
      getProductById,
      getSettings,
      listTaxClasses: async () => [],
      listTaxRates: async () => [],
      createOrder,
      createAuditLog,
      getOrderByIdempotencyKey,
      getRegisterById,
      getRegisters,
      getOpenDrawerSession,
      getOpenShiftForRegister,
      getTenderType,
    }),
  },
}));

const { default: config } = await import('../../../config');
const { DEFAULT_ORG_ID } = await import('../../middleware/auth');
const { default: app } = await import('../../../app');

const TEA = { id: 'p-tea', name: 'Tea', basePrice: 5, variants: [{ id: 'v1', stock: 100, enabled: true }] };
const REGISTER = {
  id: 'reg-1', orgId: DEFAULT_ORG_ID, displayCode: 'MAIN-01', registerNumber: 1, hasCashDrawer: true,
  acceptsCash: true, canRefund: true, status: 'active',
};
const TYPE_ID = '3f6c1f0e-8f0b-4d57-9a43-0b6b3f2f2f10';
const TYPE = { id: TYPE_ID, name: 'Check', enabled: true, sortOrder: 0, referenceMode: 'required', referenceLabel: 'Check #' };
/** 2 x $5 = $10.00 repriced. */
const sale = (payments: unknown[], extra: Record<string, unknown> = {}) => ({
  items: [{ productId: 'p-tea', variantId: 'v1', quantity: 2 }],
  paymentMethod: 'Split',
  payments,
  ...extra,
});
const check = (extra: Record<string, unknown> = {}) => ({ method: 'custom', amount: 10, tenderTypeId: TYPE_ID, reference: '1042', ...extra });

const token = () => jwt.sign({ id: 'u1', email: 'admin@example.com', roleIds: ['r1'] }, config.jwt.secret, { expiresIn: '1h' });
const post = (body: Record<string, unknown>) => request(app).post('/api/orders').set('Authorization', `Bearer ${token()}`).send(body);

beforeEach(() => {
  vi.clearAllMocks();
  getUserByEmail.mockResolvedValue({
    id: 'u1', email: 'admin@example.com', status: 'active', orgId: DEFAULT_ORG_ID, roleIds: ['r1'],
    roles: [{ id: 'r1', name: 'Admin', systemRole: 'admin', permissions: {} }],
  });
  getProductById.mockResolvedValue(TEA);
  getSettings.mockResolvedValue({ taxRateDefault: 0 });
  createAuditLog.mockResolvedValue({});
  getRegisters.mockResolvedValue([REGISTER]);
  getRegisterById.mockResolvedValue(REGISTER);
  getOpenDrawerSession.mockResolvedValue(null);
  getOpenShiftForRegister.mockResolvedValue(null);
  getOrderByIdempotencyKey.mockResolvedValue(null);
  getTenderType.mockResolvedValue(TYPE);
  createOrder.mockImplementation(async (order: Record<string, unknown>) => ({ id: 'o1', ...order }));
});

describe('a sale paid with a custom payment type', () => {
  it('records the type, its name and the trimmed reference, and names the sale after it', async () => {
    const response = await post(sale([check({ reference: '  1042 ' })]));

    expect(response.status).toBe(201);
    expect(getTenderType).toHaveBeenCalledWith(TYPE_ID);
    expect(createOrder.mock.calls[0][0]).toMatchObject({
      paymentMethod: 'Check',
      payments: [{ method: 'custom', amount: 10, reference: '1042', tenderTypeId: TYPE_ID, tenderName: 'Check' }],
    });
  });

  it('splits with cash', async () => {
    const response = await post(sale([{ method: 'cash', amount: 4 }, check({ amount: 6 })]));

    expect(response.status).toBe(201);
    expect(createOrder.mock.calls[0][0].payments).toHaveLength(2);
    expect(createOrder.mock.calls[0][0].paymentMethod).toBe('Split');
  });

  it('refuses a blank reference when the type requires one, with a 400', async () => {
    const response = await post(sale([check({ reference: '  ' })]));

    expect(response.status).toBe(400);
    expect(response.body.error).toContain('Check needs Check #');
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('refuses a reference over 64 characters', async () => {
    const response = await post(sale([check({ reference: 'x'.repeat(65) })]));
    expect(response.status).toBe(400);
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('ignores a tender name the client sends: the name comes from the type', async () => {
    await post(sale([check({ tenderName: 'Cash' })]));
    expect(createOrder.mock.calls[0][0].payments[0].tenderName).toBe('Check');
  });

  it("refuses another org's type, which the lookup cannot see, as an unknown one", async () => {
    getTenderType.mockResolvedValue(null);
    const response = await post(sale([check()]));

    expect(response.status).toBe(400);
    expect(response.body.error).toContain('not available');
  });

  it('refuses a custom payment with no type id, or one that is not a uuid', async () => {
    expect((await post(sale([{ method: 'custom', amount: 10 }]))).status).toBe(400);
    expect((await post(sale([check({ tenderTypeId: 'nope' })]))).status).toBe(400);
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('hides a disabled type from a live sale but accepts it from an offline queue', async () => {
    getTenderType.mockResolvedValue({ ...TYPE, enabled: false });

    expect((await post(sale([check()]))).status).toBe(400);
    expect(createOrder).not.toHaveBeenCalled();

    const queued = await post(sale([check()], { offlineCreatedAt: 1_700_000_000_000, idempotencyKey: TYPE_ID }));
    expect(queued.status).toBe(201);
    expect(createOrder.mock.calls[0][0].payments[0].tenderName).toBe('Check');
  });
});

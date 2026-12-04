import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

/**
 * Queued (offline) sales through `POST /api/orders`: replay, repricing against what the cashier was
 * shown, the org guard and the offline gift card cap. Pricing itself is covered by orderCheckout.test.ts.
 */
const getUserByEmail = vi.fn();
const getProductById = vi.fn();
const getSettings = vi.fn();
const createOrder = vi.fn();
const createAuditLog = vi.fn();
const getAllOrders = vi.fn();
const getOrderById = vi.fn();
const getOrderByIdempotencyKey = vi.fn();
const getRegisterById = vi.fn();
const getRegisters = vi.fn();
const getOpenDrawerSession = vi.fn();
const getOpenShiftForRegister = vi.fn();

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
      getAllOrders,
      getOrderById,
      getOrderByIdempotencyKey,
      getRegisterById,
      getRegisters,
      getOpenDrawerSession,
      getOpenShiftForRegister,
    }),
  },
}));

const { default: config } = await import('../../../config');
const { DEFAULT_ORG_ID } = await import('../../middleware/auth');
const { ConflictError } = await import('../../../utils/errors');
const { DUPLICATE_IDEMPOTENCY_KEY } = await import('../../../adapters/db/types');
const { default: app } = await import('../../../app');

const TEA = { id: 'p-tea', name: 'Tea', basePrice: 5, variants: [{ id: 'v1', stock: 100, enabled: true }] };
const REGISTER = {
  id: 'reg-1',
  orgId: DEFAULT_ORG_ID,
  displayCode: 'MAIN-01',
  registerNumber: 1,
  hasCashDrawer: true,
  acceptsCash: true,
  canRefund: true,
  status: 'active',
};
const KEY = '3f6c1f0e-8f0b-4d57-9a43-0b6b3f2f2f10';
/** 4 x $5 = $20.00 repriced. */
const SALE = {
  items: [{ productId: 'p-tea', variantId: 'v1', quantity: 4 }],
  paymentMethod: 'Cash',
  idempotencyKey: KEY,
  offlineCreatedAt: 1_700_000_000_000,
  shownTotalCents: 2000,
  orgId: DEFAULT_ORG_ID,
};

const token = () => jwt.sign({ id: 'u1', email: 'admin@example.com', roleIds: ['r1'] }, config.jwt.secret, { expiresIn: '1h' });
const post = (body: Record<string, unknown>) =>
  request(app).post('/api/orders').set('Authorization', `Bearer ${token()}`).send(body);

/** A tiny in-memory stand-in for the unique (org, key) index. */
const byKey = new Map<string, Record<string, unknown>>();

beforeEach(() => {
  vi.clearAllMocks();
  byKey.clear();
  getUserByEmail.mockResolvedValue({
    id: 'u1',
    email: 'admin@example.com',
    status: 'active',
    orgId: DEFAULT_ORG_ID,
    roleIds: ['r1'],
    roles: [{ id: 'r1', name: 'Admin', systemRole: 'admin', permissions: {} }],
  });
  getProductById.mockResolvedValue(TEA);
  getSettings.mockResolvedValue({ taxRateDefault: 0 });
  createAuditLog.mockResolvedValue({});
  getRegisters.mockResolvedValue([REGISTER]);
  getRegisterById.mockResolvedValue(REGISTER);
  getOpenDrawerSession.mockResolvedValue(null);
  getOpenShiftForRegister.mockResolvedValue(null);
  getOrderByIdempotencyKey.mockImplementation(async (_org: string, key: string) => byKey.get(key) ?? null);
  createOrder.mockImplementation(async (order: Record<string, unknown>) => {
    const key = order.idempotencyKey as string | undefined;
    if (key && byKey.has(key)) throw new ConflictError('dup', DUPLICATE_IDEMPOTENCY_KEY);
    const created = { id: `o${byKey.size + 1}`, ...order };
    if (key) byKey.set(key, created);
    return created;
  });
});

describe('replay', () => {
  it('returns the first order with 200 when the same key is sent twice', async () => {
    const first = await post(SALE);
    const second = await post(SALE);

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.data.id).toBe(first.body.data.id);
    expect(createOrder).toHaveBeenCalledTimes(1);
  });

  it('creates one order when two replays race past the lookup', async () => {
    getOrderByIdempotencyKey.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    const [a, b] = await Promise.all([post(SALE), post(SALE)]);

    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.body.data.id).toBe(b.body.data.id);
    expect(byKey.size).toBe(1);
  });

  it('rejects a key that is not a UUID', async () => {
    const response = await post({ ...SALE, idempotencyKey: 'not-a-uuid' });
    expect(response.status).toBe(400);
    expect(createOrder).not.toHaveBeenCalled();
  });
});

describe('repricing', () => {
  it('records the difference when the price moved since the cashier saw it', async () => {
    const response = await post({ ...SALE, shownTotalCents: 1800 });

    expect(response.status).toBe(201);
    expect(createOrder.mock.calls[0][0]).toMatchObject({ total: 20, offlinePriceDiffCents: 200, offlineCreatedAt: 1_700_000_000_000 });
  });

  it('records nothing when the shown total matches', async () => {
    await post(SALE);
    expect(createOrder.mock.calls[0][0].offlinePriceDiffCents).toBeNull();
  });

  it('never takes the total from the client', async () => {
    await post({ ...SALE, total: 1, shownTotalCents: 100 });
    expect(createOrder.mock.calls[0][0]).toMatchObject({ total: 20, offlinePriceDiffCents: 1900 });
  });

  it('lists only the flagged orders for a manager', async () => {
    getAllOrders.mockResolvedValue([
      { id: 'a', offlinePriceDiffCents: null },
      { id: 'b', offlinePriceDiffCents: 200 },
    ]);
    const all = await request(app).get('/api/orders').set('Authorization', `Bearer ${token()}`);
    const flagged = await request(app).get('/api/orders?offlinePriceDiff=true').set('Authorization', `Bearer ${token()}`);

    expect(all.body.data).toHaveLength(2);
    expect(flagged.body.data.map((o: { id: string }) => o.id)).toEqual(['b']);
  });
});

describe('org guard', () => {
  it('refuses with 409 and creates nothing when the sale names another org', async () => {
    const response = await post({ ...SALE, orgId: '00000000-0000-0000-0000-0000000000ff' });

    expect(response.status).toBe(409);
    expect(response.body.error?.code ?? response.body.code).toBe('ORG_MISMATCH');
    expect(createOrder).not.toHaveBeenCalled();
  });
});

describe('offline gift card cap', () => {
  const GIFT = { ...SALE, paymentMethod: 'Gift Card', payments: [{ method: 'gift_card', amount: 20, reference: 'CODE' }] };

  it('refuses a gift card payment over the cap and creates nothing', async () => {
    getSettings.mockResolvedValue({ taxRateDefault: 0, config: { offlineGiftCardCapCents: 1000 } });
    const response = await post(GIFT);

    expect(response.status).toBe(422);
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('refuses any gift card payment when no cap is set', async () => {
    const response = await post(GIFT);
    expect(response.status).toBe(422);
  });
});

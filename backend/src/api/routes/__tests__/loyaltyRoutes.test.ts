import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

/**
 * Loyalty at checkout and the loyalty routes. Points arithmetic is unit-tested in
 * `loyalty/__tests__`; these cover the wiring: the server prices the redemption, the sale is saved
 * before points move, and off mode never writes.
 */
const getUserByEmail = vi.fn();
const getProductById = vi.fn();
const getSettings = vi.fn();
const createOrder = vi.fn();
const createAuditLog = vi.fn();
const logDiscountUsage = vi.fn();
const getRegisterById = vi.fn();
const getRegisters = vi.fn();
const getOpenDrawerSession = vi.fn();
const getOpenShiftForRegister = vi.fn();
const getCustomerById = vi.fn();
const getLoyaltyProgram = vi.fn();
const getLoyaltyAccount = vi.fn();
const applyLoyaltyPoints = vi.fn();
const getLoyaltyOrderTransactions = vi.fn();
const saveLoyaltyProgram = vi.fn();
const getExternalLoyaltyId = vi.fn();
const setExternalLoyaltyId = vi.fn();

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
      logDiscountUsage,
      getRegisterById,
      getRegisters,
      getOpenDrawerSession,
      getOpenShiftForRegister,
      getCustomerById,
      getLoyaltyProgram,
      getLoyaltyAccount,
      applyLoyaltyPoints,
      getLoyaltyOrderTransactions,
      saveLoyaltyProgram,
      getExternalLoyaltyId,
      setExternalLoyaltyId,
    }),
  },
}));

const { default: config } = await import('../../../config');
const { DEFAULT_ORG_ID } = await import('../../middleware/auth');
const { default: app } = await import('../../../app');

const TEA = { id: 'p-tea', name: 'Tea', basePrice: 5, variants: [{ id: 'v1', stock: 100, enabled: true }] };
const CART = { items: [{ productId: 'p-tea', variantId: 'v1', quantity: 4 }], paymentMethod: 'Cash' };
const PROGRAM = { id: 'prog', name: 'P', description: null, pointsPerDollar: 1, pointsRedemptionRate: 100, minPointsRedemption: 100, tiers: [], isActive: true };
const ON = { taxRateDefault: 0, features: { loyalty: true }, providers: { loyalty: 'internal' } };
const REGISTER = {
  id: 'reg-1', orgId: DEFAULT_ORG_ID, displayCode: 'MAIN-01', registerNumber: 1, hasCashDrawer: true,
  acceptsCash: true, canRefund: true, status: 'active',
};

const token = () => jwt.sign({ id: 'u1', email: 'admin@example.com', roleIds: ['r1'] }, config.jwt.secret, { expiresIn: '1h' });
const post = (path: string, body: unknown) => request(app).post(path).set('Authorization', `Bearer ${token()}`).send(body as object);
const put = (path: string, body: unknown) => request(app).put(path).set('Authorization', `Bearer ${token()}`).send(body as object);
const get = (path: string) => request(app).get(path).set('Authorization', `Bearer ${token()}`);

beforeEach(() => {
  vi.clearAllMocks();
  getUserByEmail.mockResolvedValue({
    id: 'u1', email: 'admin@example.com', status: 'active', orgId: '00000000-0000-0000-0000-000000000001', roleIds: ['r1'],
    roles: [{ id: 'r1', name: 'Admin', systemRole: 'admin', permissions: {} }],
  });
  getProductById.mockResolvedValue(TEA);
  getSettings.mockResolvedValue(ON);
  createAuditLog.mockResolvedValue({});
  logDiscountUsage.mockResolvedValue({});
  getRegisters.mockResolvedValue([REGISTER]);
  getRegisterById.mockResolvedValue(REGISTER);
  getOpenDrawerSession.mockResolvedValue(null);
  getOpenShiftForRegister.mockResolvedValue(null);
  createOrder.mockImplementation(async (order: Record<string, unknown>) => ({ id: 'o1', createdAt: Date.now(), ...order }));
  getCustomerById.mockResolvedValue({ id: 'cust-1' });
  getLoyaltyProgram.mockResolvedValue(PROGRAM);
  getLoyaltyAccount.mockResolvedValue({ points: 1000, lifetimePoints: 1000, tier: 'standard' });
  applyLoyaltyPoints.mockResolvedValue({});
  getLoyaltyOrderTransactions.mockResolvedValue([]);
});

describe('checkout with loyalty', () => {
  it('prices the redemption on the server and hands it to createOrder, which debits inside the sale', async () => {
    // $20 less 500 points ($5.00) is $15.00: the client's own discountTotal counts for nothing.
    const response = await post('/api/orders', { ...CART, discountTotal: 999, loyalty: { customerId: 'cust-1', redeemPoints: 500 } });

    expect(response.status).toBe(201);
    expect(createOrder.mock.calls[0][0]).toMatchObject({
      discountTotal: 5,
      total: 15,
      loyaltyRedemption: { customerId: 'cust-1', points: 500, discountCents: 500 },
      loyaltyActorId: 'u1',
    });
    // After the sale only the earn runs here, and the discount is logged.
    expect(applyLoyaltyPoints.mock.calls.map((c) => [c[0].type, c[0].points, c[0].orderId])).toEqual([['earn', 15, 'o1']]);
    expect(logDiscountUsage.mock.calls[0][0]).toMatchObject({ discountSource: 'loyalty', discountAmount: 5, orderId: 'o1' });
  });

  it('saves no order and earns nothing when the debit inside the sale is refused', async () => {
    const { ConflictError } = await import('../../../utils/errors');
    createOrder.mockRejectedValue(new ConflictError('Not enough loyalty points', 'LOYALTY_INSUFFICIENT_POINTS'));
    const response = await post('/api/orders', { ...CART, loyalty: { customerId: 'cust-1', redeemPoints: 500 } });
    expect(response.status).toBe(409);
    expect(JSON.stringify(response.body)).toContain('LOYALTY_INSUFFICIENT_POINTS');
    expect(applyLoyaltyPoints).not.toHaveBeenCalled();
    expect(logDiscountUsage).not.toHaveBeenCalled();
  });

  it('refuses points beyond the balance before saving anything', async () => {
    getLoyaltyAccount.mockResolvedValue({ points: 120 });
    const response = await post('/api/orders', { ...CART, loyalty: { customerId: 'cust-1', redeemPoints: 500 } });
    expect(response.status).toBe(400);
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('earns without redeeming when only a customer is given', async () => {
    const response = await post('/api/orders', { ...CART, loyalty: { customerId: 'cust-1' } });
    expect(response.status).toBe(201);
    expect(applyLoyaltyPoints.mock.calls.map((c) => c[0].type)).toEqual(['earn']);
  });

  it('writes nothing with the feature off, and refuses a redemption', async () => {
    getSettings.mockResolvedValue({ taxRateDefault: 0 });
    expect((await post('/api/orders', { ...CART, loyalty: { customerId: 'cust-1' } })).status).toBe(201);
    expect(applyLoyaltyPoints).not.toHaveBeenCalled();
    createOrder.mockClear();
    expect((await post('/api/orders', { ...CART, loyalty: { customerId: 'cust-1', redeemPoints: 500 } })).status).toBe(403);
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('writes nothing on the external provider', async () => {
    getSettings.mockResolvedValue({ ...ON, providers: { loyalty: 'external' } });
    expect((await post('/api/orders', { ...CART, loyalty: { customerId: 'cust-1' } })).status).toBe(201);
    expect(applyLoyaltyPoints).not.toHaveBeenCalled();
  });

  it('still completes the sale when the earn fails afterwards', async () => {
    applyLoyaltyPoints.mockRejectedValue(new Error('db down'));
    const response = await post('/api/orders', { ...CART, loyalty: { customerId: 'cust-1', redeemPoints: 500 } });
    expect(response.status).toBe(201);
  });

  it('quotes the redemption without writing', async () => {
    const response = await post('/api/orders/quote', { items: CART.items, loyalty: { customerId: 'cust-1', redeemPoints: 500 } });
    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({ discountTotal: 5, total: 15, netSalesCents: 1500 });
    expect(response.body.data.loyaltyRedemption).toEqual({ customerId: 'cust-1', points: 500, discountCents: 500 });
    expect(applyLoyaltyPoints).not.toHaveBeenCalled();
  });
});

describe('loyalty routes', () => {
  it('reads the program and the provider mode', async () => {
    const response = await get('/api/loyalty/program');
    expect(response.body.data).toEqual({ mode: 'internal', program: PROGRAM });
  });

  it('saves the program, audited, and rejects nonsense', async () => {
    saveLoyaltyProgram.mockResolvedValue({ ...PROGRAM, name: 'Perks' });
    const body = { name: 'Perks', pointsPerDollar: 2, pointsRedemptionRate: 100, minPointsRedemption: 100, tiers: [] };
    const response = await put('/api/loyalty/program', body);
    expect(response.status).toBe(200);
    expect(saveLoyaltyProgram).toHaveBeenCalledWith(expect.objectContaining({ name: 'Perks', pointsPerDollar: 2 }));
    expect(createAuditLog).toHaveBeenCalled();
    expect((await put('/api/loyalty/program', { ...body, pointsRedemptionRate: 0 })).status).toBe(400);
    expect((await put('/api/loyalty/program', { ...body, extra: 1 })).status).toBe(400);
  });

  it('creates the program when there is none yet', async () => {
    getLoyaltyProgram.mockResolvedValue(null);
    saveLoyaltyProgram.mockResolvedValue(PROGRAM);
    const response = await put('/api/loyalty/program', { name: 'P', pointsPerDollar: 1, pointsRedemptionRate: 100, minPointsRedemption: 100 });
    expect(response.status).toBe(200);
  });

  it('looks a customer up, or 404s', async () => {
    const found = await get('/api/loyalty/customers/cust-1');
    expect(found.body.data).toMatchObject({ mode: 'internal', points: 1000, redemptionRate: 100 });
    getCustomerById.mockResolvedValue(null);
    expect((await get('/api/loyalty/customers/nobody')).status).toBe(404);
  });

  it('stores an external id only for external stores', async () => {
    expect((await put('/api/loyalty/customers/cust-1/external-id', { externalId: 'x-1' })).status).toBe(409);
    getSettings.mockResolvedValue({ ...ON, providers: { loyalty: 'external' } });
    setExternalLoyaltyId.mockResolvedValue(true);
    const ok = await put('/api/loyalty/customers/cust-1/external-id', { externalId: 'x-1' });
    expect(ok.status).toBe(200);
    expect(setExternalLoyaltyId).toHaveBeenCalledWith('cust-1', 'x-1');
    setExternalLoyaltyId.mockResolvedValue(false);
    expect((await put('/api/loyalty/customers/nobody/external-id', { externalId: 'x-1' })).status).toBe(404);
    expect((await put('/api/loyalty/customers/cust-1/external-id', { externalId: '' })).status).toBe(400);
  });
});

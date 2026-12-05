import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

/**
 * Route-level checkout behaviour: how `POST /api/orders` composes pricing,
 * discounts, tender, and change. The arithmetic itself is unit-tested in the
 * services; these cover the wiring, which is where the mistakes have been.
 */
const getUserByEmail = vi.fn();
const getProductById = vi.fn();
const getSettings = vi.fn();
const createOrder = vi.fn();
const createAuditLog = vi.fn();
const getDiscountTypeById = vi.fn();
const logDiscountUsage = vi.fn();
const incrementPromoCodeUsage = vi.fn();
const getPromoCodeById = vi.fn();
const updateTerminalTransactionByChargeId = vi.fn();
const getAllOrders = vi.fn();
const getOrderById = vi.fn();
const getOrdersByCustomerEmail = vi.fn();
const getRegisterById = vi.fn();
const getRegisters = vi.fn();
const getOpenDrawerSession = vi.fn();
const getOpenShiftForRegister = vi.fn();
const getPaymentAttemptById = vi.fn();
const updatePaymentAttempt = vi.fn();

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
      getDiscountTypeById,
      getPromoCodeById,
      logDiscountUsage,
      incrementPromoCodeUsage,
      updateTerminalTransactionByChargeId,
      getAllOrders,
      getOrderById,
      getOrdersByCustomerEmail,
      getRegisterById,
      getRegisters,
      getOpenDrawerSession,
      getOpenShiftForRegister,
      getPaymentAttemptById,
      updatePaymentAttempt,
    }),
  },
}));

const { default: config } = await import('../../../config');
const { DEFAULT_ORG_ID } = await import('../../middleware/auth');
const { default: app } = await import('../../../app');

const TEA = {
  id: 'p-tea',
  name: 'Tea',
  basePrice: 5,
  variants: [{ id: 'v1', stock: 100, enabled: true }],
};

const CART = { items: [{ productId: 'p-tea', variantId: 'v1', quantity: 4 }] };

/** The register a caller resolves to when no `X-Register-Id` is sent. */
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

function token(): string {
  return jwt.sign({ id: 'u1', email: 'admin@example.com', roleIds: ['r1'] }, config.jwt.secret, {
    expiresIn: '1h',
  });
}

/** What the route asked the adapter to store. */
const stored = () => createOrder.mock.calls[0][0];

beforeEach(() => {
  vi.clearAllMocks();
  getUserByEmail.mockResolvedValue({
    id: 'u1',
    email: 'admin@example.com',
    status: 'active',
    orgId: '00000000-0000-0000-0000-000000000001',
    roleIds: ['r1'],
    roles: [{ id: 'r1', name: 'Admin', systemRole: 'admin', permissions: {} }],
  });
  getProductById.mockResolvedValue(TEA);
  getSettings.mockResolvedValue({ taxRateDefault: 0 });
  createAuditLog.mockResolvedValue({});
  logDiscountUsage.mockResolvedValue({});
  incrementPromoCodeUsage.mockResolvedValue(undefined);
  updateTerminalTransactionByChargeId.mockResolvedValue(undefined);
  getAllOrders.mockResolvedValue([{ id: 'o1' }]);
  getOrderById.mockResolvedValue({ id: 'o1', total: 20, payments: [] });
  getOrdersByCustomerEmail.mockResolvedValue([{ id: 'o1' }]);
  getRegisters.mockResolvedValue([REGISTER]);
  getRegisterById.mockResolvedValue(REGISTER);
  getOpenDrawerSession.mockResolvedValue(null);
  getOpenShiftForRegister.mockResolvedValue(null);
  createOrder.mockImplementation(async (order: Record<string, unknown>) => ({
    id: 'o1',
    createdAt: Date.now(),
    ...order,
  }));
});

describe('tender', () => {
  it('turns a single payment method into one payment covering the sale', async () => {
    await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token()}`)
      .send({ ...CART, paymentMethod: 'Cash' });

    expect(stored().payments).toEqual([{ method: 'cash', amount: 20 }]);
    expect(stored().paymentMethod).toBe('Cash');
  });

  it('records a split and summarises it as Split', async () => {
    await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token()}`)
      .send({
        ...CART,
        paymentMethod: 'Cash',
        payments: [
          { method: 'cash', amount: 12 },
          { method: 'card', amount: 8 },
        ],
      });

    expect(stored().paymentMethod).toBe('Split');
    expect(stored().payments).toHaveLength(2);
  });

  it('refuses a split that does not add up to the repriced total', async () => {
    const response = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token()}`)
      .send({
        ...CART,
        paymentMethod: 'Cash',
        payments: [{ method: 'cash', amount: 5 }],
      });

    expect(response.status).toBe(400);
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('validates the split against the server total, not the claimed one', async () => {
    const response = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token()}`)
      // Claims the sale is $5 and pays $5. It is actually $20.
      .send({ ...CART, subtotal: 5, total: 5, paymentMethod: 'Cash', payments: [{ method: 'cash', amount: 5 }] });

    expect(response.status).toBe(400);
  });
});

describe('tips', () => {
  it('tenders and gives change against the total including the tip', async () => {
    getSettings.mockResolvedValue({ taxRateDefault: 0, features: { tips: true } });
    const response = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token()}`)
      .send({ ...CART, paymentMethod: 'Cash', tip: { presetBps: 2000 }, cashTendered: 30 });

    expect(response.status).toBe(201);
    expect(stored()).toMatchObject({ tip: 4, total: 24, changeGiven: 6 });
    expect(stored().payments).toEqual([{ method: 'cash', amount: 24 }]);
  });

  it('refuses a tip while the feature is off', async () => {
    const response = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token()}`)
      .send({ ...CART, paymentMethod: 'Cash', tip: { amountCents: 100 } });

    expect(response.status).toBe(400);
    expect(createOrder).not.toHaveBeenCalled();
  });
});

describe('cash and change', () => {
  it('records what was tendered and what came back', async () => {
    await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token()}`)
      .send({ ...CART, paymentMethod: 'Cash', cashTendered: 50 });

    expect(stored().amountTendered).toBe(50);
    expect(stored().changeGiven).toBe(30);
  });

  it('refuses a tender that does not cover the sale', async () => {
    const response = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token()}`)
      .send({ ...CART, paymentMethod: 'Cash', cashTendered: 5 });

    expect(response.status).toBe(400);
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('gives change against the cash portion of a split, not the whole total', async () => {
    // $20 sale: $8 on a card, $12 cash, $20 handed over. Change is $8, not $0 —
    // and certainly not change against the card's share.
    await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token()}`)
      .send({
        ...CART,
        paymentMethod: 'Cash',
        cashTendered: 20,
        payments: [
          { method: 'card', amount: 8 },
          { method: 'cash', amount: 12 },
        ],
      });

    expect(stored().changeGiven).toBe(8);
  });

  it('leaves the cash fields unset on a card sale', async () => {
    await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token()}`)
      .send({ ...CART, paymentMethod: 'Card' });

    expect(stored().amountTendered).toBeUndefined();
    expect(stored().changeGiven).toBeUndefined();
  });
});

describe('discount usage', () => {
  beforeEach(() => {
    getDiscountTypeById.mockResolvedValue({
      id: 'd1',
      name: 'Senior',
      discountType: 'percentage',
      discountValue: 10,
      isActive: true,
      showInPos: true,
    });
  });

  it('logs the amount the server computed, not the one it was sent', async () => {
    await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token()}`)
      .send({
        ...CART,
        paymentMethod: 'Cash',
        discountTotal: 999,
        appliedDiscounts: [{ source: 'quick_discount', id: 'd1' }],
      });

    // 10% of $20.
    expect(logDiscountUsage.mock.calls[0][0].discountAmount).toBe(2);
  });

  it('burns a promo redemption without the client asking', async () => {
    getPromoCodeById.mockResolvedValue({
      id: 'p1',
      name: 'FIVER',
      discountType: 'fixed',
      discountValue: 5,
      isActive: true,
    });

    await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token()}`)
      .send({
        ...CART,
        paymentMethod: 'Cash',
        appliedDiscounts: [{ source: 'promo_code', id: 'p1' }],
      });

    expect(incrementPromoCodeUsage).toHaveBeenCalledWith('p1');
  });

  it('completes the sale even when usage logging fails', async () => {
    // The sale is already committed by then; losing a reporting row must not
    // tell the caller a completed order did not happen.
    logDiscountUsage.mockRejectedValue(new Error('usage table is gone'));

    const response = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token()}`)
      .send({
        ...CART,
        paymentMethod: 'Cash',
        appliedDiscounts: [{ source: 'quick_discount', id: 'd1' }],
      });

    expect(response.status).toBe(201);
  });
});

describe('register attribution', () => {
  it('stamps registerId and cashierUserId on every sale', async () => {
    await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token()}`)
      .send({ ...CART, paymentMethod: 'Card' });

    expect(stored().registerId).toBe('reg-1');
    expect(stored().cashierUserId).toBe('u1');
    expect(stored().overrideByUserId).toBeNull();
  });

  it('links a cash sale to the register\'s open drawer session', async () => {
    getOpenDrawerSession.mockResolvedValue({ id: 'ds-1', registerId: 'reg-1', status: 'open' });

    await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token()}`)
      .send({ ...CART, paymentMethod: 'Cash' });

    expect(getOpenDrawerSession).toHaveBeenCalledWith('reg-1');
    expect(stored().drawerSessionId).toBe('ds-1');
  });

  it('does not look up a drawer session for a card-only sale', async () => {
    await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token()}`)
      .send({ ...CART, paymentMethod: 'Card' });

    expect(getOpenDrawerSession).not.toHaveBeenCalled();
    expect(stored().drawerSessionId).toBeNull();
  });

  it('leaves drawerSessionId null for a cash sale into a register with nothing open, without blocking the sale', async () => {
    getOpenDrawerSession.mockResolvedValue(null);

    const response = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token()}`)
      .send({ ...CART, paymentMethod: 'Cash' });

    expect(response.status).toBe(201);
    expect(stored().drawerSessionId).toBeNull();
  });

  it('links the cash leg of a split tender to the open drawer session', async () => {
    getOpenDrawerSession.mockResolvedValue({ id: 'ds-2', registerId: 'reg-1', status: 'open' });

    await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token()}`)
      .send({
        ...CART,
        paymentMethod: 'Cash',
        payments: [
          { method: 'cash', amount: 12 },
          { method: 'card', amount: 8 },
        ],
      });

    expect(getOpenDrawerSession).toHaveBeenCalledWith('reg-1');
    expect(stored().drawerSessionId).toBe('ds-2');
  });

  it('rejects a cash tender at a register with accepts_cash false', async () => {
    getRegisters.mockResolvedValue([{ ...REGISTER, acceptsCash: false }]);
    getRegisterById.mockResolvedValue({ ...REGISTER, acceptsCash: false });

    const response = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token()}`)
      .send({ ...CART, paymentMethod: 'Cash' });

    expect(response.status).toBe(422);
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('rejects the cash leg of a split tender at a register with accepts_cash false', async () => {
    getRegisters.mockResolvedValue([{ ...REGISTER, acceptsCash: false }]);
    getRegisterById.mockResolvedValue({ ...REGISTER, acceptsCash: false });

    const response = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token()}`)
      .send({
        ...CART,
        paymentMethod: 'Cash',
        payments: [
          { method: 'cash', amount: 12 },
          { method: 'card', amount: 8 },
        ],
      });

    expect(response.status).toBe(422);
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('allows a wholly-card sale at a register with accepts_cash false', async () => {
    getRegisters.mockResolvedValue([{ ...REGISTER, acceptsCash: false }]);
    getRegisterById.mockResolvedValue({ ...REGISTER, acceptsCash: false });

    const response = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token()}`)
      .send({ ...CART, paymentMethod: 'Card' });

    expect(response.status).toBe(201);
  });

  /**
   * `resolveCallerRegister` (registerContext.ts) only ever returns an active
   * register: an inactive X-Register-Id is rejected inside it as a 400
   * before the route ever sees a register object, and the no-header fallback
   * only ever considers active registers. So the "not active" case actually
   * surfaces here as a 400 from resolution, not the 409 the route's own
   * (currently unreachable) defense-in-depth check would raise. This mirrors
   * existing behavior in drawer.test.ts's equivalent case.
   */
  it('rejects checkout when X-Register-Id names an inactive register', async () => {
    getRegisterById.mockResolvedValue({ ...REGISTER, status: 'disabled' });

    const response = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token()}`)
      .set('X-Register-Id', 'reg-1')
      .send({ ...CART, paymentMethod: 'Card' });

    expect(response.status).toBe(400);
    expect(createOrder).not.toHaveBeenCalled();
  });
});

describe('card linkage', () => {
  it('attaches the terminal transaction to the order', async () => {
    await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token()}`)
      .send({ ...CART, paymentMethod: 'Card', cardTransactionId: 'ch_1', cardAuthCode: 'A42' });

    expect(updateTerminalTransactionByChargeId).toHaveBeenCalledWith('ch_1', {
      orderId: 'o1',
      status: 'approved',
      authCode: 'A42',
    });
  });
});

describe('reading orders', () => {
  it('lists orders', async () => {
    const response = await request(app)
      .get('/api/orders')
      .set('Authorization', `Bearer ${token()}`);

    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(1);
  });

  it('returns one order with its payments', async () => {
    const response = await request(app)
      .get('/api/orders/o1')
      .set('Authorization', `Bearer ${token()}`);

    expect(response.status).toBe(200);
    expect(response.body.data.id).toBe('o1');
  });

  it('404s on an order that does not exist', async () => {
    getOrderById.mockResolvedValue(null);

    const response = await request(app)
      .get('/api/orders/nope')
      .set('Authorization', `Bearer ${token()}`);

    expect(response.status).toBe(404);
  });

  it('finds the orders belonging to a customer email', async () => {
    const response = await request(app)
      .get(`/api/orders/customer/${encodeURIComponent('buyer@example.com')}`)
      .set('Authorization', `Bearer ${token()}`);

    expect(response.status).toBe(200);
    expect(getOrdersByCustomerEmail).toHaveBeenCalledWith('buyer@example.com');
  });

  it('needs orders.read, not merely a session', async () => {
    getUserByEmail.mockResolvedValue({
      id: 'u1',
      email: 'admin@example.com',
      status: 'active',
      orgId: '00000000-0000-0000-0000-000000000001',
      roleIds: ['r1'],
      roles: [{ id: 'r1', name: 'Standard', systemRole: 'standard', permissions: { orders: { read: false } } }],
    });

    expect((await request(app).get('/api/orders').set('Authorization', `Bearer ${token()}`)).status).toBe(403);
  });
});

describe('binding a card payment attempt to the sale', () => {
  const ATTEMPT_ID = '11111111-1111-4111-8111-111111111111';
  const cardSale = () =>
    request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token()}`)
      .send({ ...CART, paymentMethod: 'Card', attemptId: ATTEMPT_ID });

  it('records the sale and marks the attempt completed against it', async () => {
    getPaymentAttemptById.mockResolvedValue({ id: ATTEMPT_ID, orderId: null, amountCents: 2000 });
    updatePaymentAttempt.mockResolvedValue({});

    const response = await cardSale();

    expect(response.status).toBe(201);
    expect(updatePaymentAttempt).toHaveBeenCalledWith(ATTEMPT_ID, { status: 'completed', orderId: 'o1' });
  });

  it('still records the sale when linking the attempt fails, since the money was taken', async () => {
    getPaymentAttemptById.mockResolvedValue({ id: ATTEMPT_ID, orderId: null, amountCents: 2000 });
    updatePaymentAttempt.mockRejectedValue(new Error('db down'));

    expect((await cardSale()).status).toBe(201);
  });

  it('404s an attempt that does not exist, and records nothing', async () => {
    getPaymentAttemptById.mockResolvedValue(null);

    const response = await cardSale();

    expect(response.status).toBe(404);
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('refuses to bind one charge to a second sale', async () => {
    getPaymentAttemptById.mockResolvedValue({ id: ATTEMPT_ID, orderId: 'o-earlier', amountCents: 2000 });

    const response = await cardSale();

    expect(response.status).toBe(409);
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('refuses a sale whose card portion differs from what was actually charged', async () => {
    // $20 of tea, but only $15 went through the terminal.
    getPaymentAttemptById.mockResolvedValue({ id: ATTEMPT_ID, orderId: null, amountCents: 1500 });

    const response = await cardSale();

    expect(response.status).toBe(422);
    expect(response.body.error).toContain('$15.00 was charged');
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('rejects an attempt id that is not a UUID', async () => {
    const response = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${token()}`)
      .send({ ...CART, paymentMethod: 'Card', attemptId: 'not-a-uuid' });

    expect(response.status).toBe(400);
    expect(getPaymentAttemptById).not.toHaveBeenCalled();
  });
});

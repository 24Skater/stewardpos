import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

/**
 * A donation at checkout (T-69) through the real app: server-validated amount, never taxed or
 * discounted, one per sale, refused when the feature is off, and the same on a quote, a card
 * charge, the customer display and a queued offline sale. The adapter is a mock.
 */
const getUserByEmail = vi.fn();
const getProductById = vi.fn();
const getSettings = vi.fn();
const createOrder = vi.fn();
const createAuditLog = vi.fn();
const getRegisterById = vi.fn();
const getRegisters = vi.fn();
const getOpenDrawerSession = vi.fn();
const getOpenShiftForRegister = vi.fn();
const createPaymentAttempt = vi.fn();
const createTerminalTransaction = vi.fn();
const createCharge = vi.fn();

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
      getRegisterById,
      getRegisters,
      getOpenDrawerSession,
      getOpenShiftForRegister,
      createPaymentAttempt,
      createTerminalTransaction,
      updatePaymentAttempt: async () => ({}),
      getOrderByIdempotencyKey: async () => null,
    }),
  },
}));

vi.mock('../../../terminal/TerminalAdapterFactory', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../terminal/TerminalAdapterFactory')>();
  return { ...actual, createTerminalAdapter: () => ({ createCharge }) };
});

const { default: config } = await import('../../../config');
const { DEFAULT_ORG_ID } = await import('../../middleware/auth');
const { default: app } = await import('../../../app');
const { DONATION_LINE_ID } = await import('../../../adapters/db/donations');

const TEA = { id: 'p-tea', name: 'Tea', basePrice: 5, variants: [{ id: 'v1', stock: 100, enabled: true }] };
/** 2 x $5 = $10.00. */
const CART = { items: [{ productId: 'p-tea', variantId: 'v1', quantity: 2 }] };
const REGISTER = {
  id: 'reg-1', orgId: DEFAULT_ORG_ID, displayCode: 'MAIN-01', registerNumber: 1,
  hasCashDrawer: true, acceptsCash: true, canRefund: true, status: 'active',
};
const ON = { taxRateDefault: 0.1, features: { donations: true }, config: {} };

const auth = () => ({
  Authorization: `Bearer ${jwt.sign({ id: 'u1', email: 'a@example.com', roleIds: ['r1'] }, config.jwt.secret, { expiresIn: '1h' })}`,
});
const pay = (body: Record<string, unknown>) =>
  request(app).post('/api/orders').set(auth()).send({ ...CART, paymentMethod: 'Cash', ...body });
const quote = (body: Record<string, unknown>) => request(app).post('/api/orders/quote').set(auth()).send({ ...CART, ...body });
const stored = () => createOrder.mock.calls[0][0];

beforeEach(() => {
  vi.clearAllMocks();
  getUserByEmail.mockResolvedValue({
    id: 'u1', email: 'a@example.com', status: 'active', orgId: DEFAULT_ORG_ID, roleIds: ['r1'],
    roles: [{ id: 'r1', name: 'Admin', systemRole: 'admin', permissions: {} }],
  });
  getProductById.mockResolvedValue(TEA);
  getSettings.mockResolvedValue(ON);
  createAuditLog.mockResolvedValue({});
  getRegisters.mockResolvedValue([REGISTER]);
  getRegisterById.mockResolvedValue(REGISTER);
  getOpenDrawerSession.mockResolvedValue(null);
  getOpenShiftForRegister.mockResolvedValue(null);
  createPaymentAttempt.mockImplementation(async (data) => ({ id: 'att-1', ...data }));
  createTerminalTransaction.mockResolvedValue({ id: 't1' });
  createCharge.mockResolvedValue({ chargeId: 'ch_1', status: 'pending' });
  createOrder.mockImplementation(async (order: Record<string, unknown>) => ({ id: 'o1', ...order }));
});

describe('a donation on a sale', () => {
  it('adds an untaxed line, records the amount and leaves the item tax alone', async () => {
    const response = await pay({ donation: { amountCents: 500 } });

    expect(response.status).toBe(201);
    const order = stored();
    expect(order.donationCents).toBe(500);
    expect(order.taxTotal).toBe(1); // 10% of the $10 tea only
    expect(order.total).toBe(16);
    expect(order.payments).toEqual([{ method: 'cash', amount: 16 }]);
    expect(order.items).toHaveLength(2);
    expect(order.items[1]).toMatchObject({
      productId: DONATION_LINE_ID, kind: 'donation', nameSnapshot: 'Donation', lineTotal: 5, taxCents: 0, lineDiscount: 0,
    });
  });

  it('ignores a client total and never takes tax or a discount on the gift', async () => {
    const response = await pay({
      donation: { amountCents: 500 },
      total: 1,
      taxTotal: 0,
      appliedDiscounts: [{ source: 'manual', type: 'percentage', value: 100, reason: 'test' }],
    });

    expect(response.status).toBe(201);
    expect(stored().total).toBe(5);
    expect(stored().discountTotal).toBe(10);
    expect(stored().taxTotal).toBe(0);
  });

  it('uses the admin label on the line', async () => {
    getSettings.mockResolvedValue({ ...ON, config: { donationLabel: 'Mission trip' } });
    await pay({ donation: { amountCents: 100 } });
    expect(stored().items[1].nameSnapshot).toBe('Mission trip');
  });

  it('sells a sale with no donation exactly as before', async () => {
    await pay({});
    expect(stored().donationCents).toBe(0);
    expect(stored().items).toHaveLength(1);
  });

  it('accepts exactly the cap and the one-cent minimum', async () => {
    expect((await pay({ donation: { amountCents: 1 } })).status).toBe(201);
    expect((await pay({ donation: { amountCents: 100_000 } })).status).toBe(201);
  });

  it.each([0, -5, 1.5, 100_001])('refuses an amount of %s cents on the server', async (amountCents) => {
    const response = await pay({ donation: { amountCents } });
    expect(response.status).toBe(400);
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('refuses over the admin cap, with the cap in the message', async () => {
    getSettings.mockResolvedValue({ ...ON, config: { donationMaxCents: 2500 } });
    const response = await pay({ donation: { amountCents: 2501 } });
    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/at most \$25\.00/);
  });

  it('takes one donation: a list or a second line is refused', async () => {
    expect((await pay({ donation: [{ amountCents: 100 }, { amountCents: 200 }] })).status).toBe(400);
    expect((await pay({ donation: { amountCents: 100, lines: 2 } })).status).toBe(400);
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('refuses the line while the feature is off, and the sale is not recorded', async () => {
    getSettings.mockResolvedValue({ taxRateDefault: 0.1, features: {}, config: {} });
    const response = await pay({ donation: { amountCents: 500 } });
    expect(response.status).toBe(403);
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('still refuses a sale with neither items nor a donation', async () => {
    const response = await request(app).post('/api/orders/quote').set(auth()).send({ items: [] });
    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/at least one item/);
  });
});

describe('a donation on a quote, a card charge and the display', () => {
  it('prices it on a quote', async () => {
    const response = await quote({ donation: { amountCents: 500 } });
    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({ donationCents: 500, taxTotal: 1, total: 16 });
  });

  it('charges the card for the donation too', async () => {
    const response = await request(app)
      .post('/api/terminal/charge').set(auth()).send({ ...CART, donation: { amountCents: 500 } });
    expect(response.status).toBeLessThan(300);
    expect(createCharge).toHaveBeenCalledWith(1600, expect.any(String), expect.anything());
  });

  it('refuses a card charge for a donation while the feature is off', async () => {
    getSettings.mockResolvedValue({ taxRateDefault: 0.1, features: {}, config: {} });
    const response = await request(app)
      .post('/api/terminal/charge').set(auth()).send({ ...CART, donation: { amountCents: 500 } });
    expect(response.status).toBe(403);
    expect(createCharge).not.toHaveBeenCalled();
  });
});

describe('a donation on a queued offline sale', () => {
  it('is repriced on sync under the same rules, and the shown total is compared', async () => {
    const response = await pay({
      donation: { amountCents: 500 },
      idempotencyKey: '3f6c1f0e-8f0b-4d57-9a43-0b6b3f2f2f10',
      offlineCreatedAt: 1_700_000_000_000,
      shownTotalCents: 1500,
      orgId: DEFAULT_ORG_ID,
    });

    expect(response.status).toBe(201);
    expect(stored()).toMatchObject({ donationCents: 500, total: 16, offlinePriceDiffCents: 100 });
  });

  it('is refused on sync when the donation is over the cap by then', async () => {
    getSettings.mockResolvedValue({ ...ON, config: { donationMaxCents: 100 } });
    const response = await pay({
      donation: { amountCents: 500 },
      idempotencyKey: '3f6c1f0e-8f0b-4d57-9a43-0b6b3f2f2f11',
      offlineCreatedAt: 1_700_000_000_000,
      orgId: DEFAULT_ORG_ID,
    });
    expect(response.status).toBe(400);
  });
});

describe('a donation-only sale (T-72)', () => {
  const ONLY = { items: [] as unknown[], donation: { amountCents: 500 } };
  const payOnly = (body: Record<string, unknown> = {}) =>
    request(app).post('/api/orders').set(auth()).send({ ...ONLY, paymentMethod: 'Cash', ...body });

  it('quotes subtotal = donation, tax 0, no discount', async () => {
    const response = await request(app).post('/api/orders/quote').set(auth()).send(ONLY);
    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({ subtotal: 5, taxTotal: 0, discountTotal: 0, total: 5, donationCents: 500 });
  });

  it('records one donation line, tax 0, paid in cash', async () => {
    const response = await payOnly({ cashTendered: 10 });
    expect(response.status).toBe(201);
    const order = stored();
    expect(order).toMatchObject({ subtotal: 5, taxTotal: 0, total: 5, donationCents: 500 });
    expect(order.items).toHaveLength(1);
    expect(order.items[0]).toMatchObject({ productId: DONATION_LINE_ID, kind: 'donation', lineTotal: 5, taxCents: 0 });
    expect(order.payments).toEqual([{ method: 'cash', amount: 5 }]);
  });

  it('ignores a discount that has nothing to apply to', async () => {
    const response = await payOnly({
      appliedDiscounts: [{ source: 'manual', type: 'percentage', value: 100, reason: 'test' }],
    });
    expect(response.status).toBe(201);
    expect(stored()).toMatchObject({ discountTotal: 0, total: 5 });
  });

  it('has a tip base of 0, so a percentage tip is 0', async () => {
    getSettings.mockResolvedValue({ ...ON, features: { donations: true, tips: true } });
    const response = await request(app)
      .post('/api/orders/quote').set(auth()).send({ ...ONLY, tip: { presetBps: 2000 } });
    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({ tip: 0, total: 5 });
  });

  it('charges the card for a donation alone', async () => {
    const response = await request(app).post('/api/terminal/charge').set(auth()).send(ONLY);
    expect(response.status).toBeLessThan(300);
    expect(createCharge).toHaveBeenCalledWith(500, expect.any(String), expect.anything());
  });

  it('is repriced on sync when queued offline', async () => {
    const response = await payOnly({
      idempotencyKey: '3f6c1f0e-8f0b-4d57-9a43-0b6b3f2f2f12',
      offlineCreatedAt: 1_700_000_000_000,
      shownTotalCents: 500,
      orgId: DEFAULT_ORG_ID,
    });
    expect(response.status).toBe(201);
    expect(stored()).toMatchObject({ donationCents: 500, total: 5 });
  });

  it('is refused when donations are off, over the cap, or empty', async () => {
    getSettings.mockResolvedValue({ taxRateDefault: 0.1, features: {}, config: {} });
    expect((await payOnly()).status).toBe(403);
    getSettings.mockResolvedValue({ ...ON, config: { donationMaxCents: 100 } });
    expect((await payOnly()).status).toBe(400);
    getSettings.mockResolvedValue(ON);
    expect((await payOnly({ donation: undefined })).status).toBe(400);
    expect(createOrder).not.toHaveBeenCalled();
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

/**
 * T-17: the one place a client number becomes a price. Quote and checkout both
 * go through `priceCart`, so each rule is exercised on both routes.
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
    }),
  },
}));

const { default: config } = await import('../../../config');
const { DEFAULT_ORG_ID } = await import('../../middleware/auth');
const { default: app } = await import('../../../app');

const ITEM = { id: 'p-item', name: 'Item', basePrice: 0, openPrice: true, variants: [] };
const TEA = { id: 'p-tea', name: 'Tea', basePrice: 5, variants: [{ id: 'v1', stock: 100, enabled: true }] };

const REGISTER = {
  id: 'reg-1',
  orgId: DEFAULT_ORG_ID,
  displayCode: 'YARD-01',
  registerNumber: 1,
  hasCashDrawer: true,
  acceptsCash: true,
  canRefund: true,
  allowOpenPrice: true,
  status: 'active',
};

const token = () =>
  jwt.sign({ id: 'u1', email: 'admin@example.com', roleIds: ['r1'] }, config.jwt.secret, { expiresIn: '1h' });

const sale = (openPriceCents?: number) => ({
  items: [{ productId: 'p-item', quantity: 2, openPriceCents }],
  paymentMethod: 'Cash',
});
const post = (path: string, body: object) =>
  request(app).post(path).set('Authorization', `Bearer ${token()}`).send(body);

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
  getProductById.mockImplementation(async (id: string) => (id === 'p-tea' ? TEA : ITEM));
  getSettings.mockResolvedValue({ taxRateDefault: 0, features: { openPrice: true } });
  createAuditLog.mockResolvedValue({});
  getRegisters.mockResolvedValue([REGISTER]);
  getRegisterById.mockResolvedValue(REGISTER);
  getOpenDrawerSession.mockResolvedValue(null);
  getOpenShiftForRegister.mockResolvedValue(null);
  createOrder.mockImplementation(async (order: Record<string, unknown>) => ({ id: 'o1', ...order }));
});

describe('POST /api/orders with an open price', () => {
  it('charges the entered amount on an allowed register and audits the sale', async () => {
    const res = await post('/api/orders', sale(250));

    expect(res.status).toBe(201);
    expect(createOrder.mock.calls[0][0]).toMatchObject({ subtotal: 5, total: 5 });
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        entity: 'open_price_sale',
        entityId: 'o1',
        after: {
          registerId: 'reg-1',
          lines: [{ index: 0, productId: 'p-item', name: 'Item', quantity: 2, unitPriceCents: 250 }],
        },
      })
    );
  });

  it('writes no open-price audit entry for a catalog sale', async () => {
    const res = await post('/api/orders', {
      items: [{ productId: 'p-tea', variantId: 'v1', quantity: 1 }],
      paymentMethod: 'Cash',
    });

    expect(res.status).toBe(201);
    expect(createAuditLog).not.toHaveBeenCalledWith(expect.objectContaining({ entity: 'open_price_sale' }));
  });

  it('rejects a register that is not marked for manual prices', async () => {
    getRegisters.mockResolvedValue([{ ...REGISTER, allowOpenPrice: false }]);
    const res = await post('/api/orders', sale(250));

    expect(res.status).toBe(400);
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('rejects an amount outside the bounds', async () => {
    expect((await post('/api/orders', sale(100_001))).status).toBe(400);
    getProductById.mockResolvedValue({ ...ITEM, openPriceMinCents: 100 });
    expect((await post('/api/orders', sale(99))).status).toBe(400);
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('rejects the field on a normal product', async () => {
    const res = await post('/api/orders', {
      items: [{ productId: 'p-tea', variantId: 'v1', quantity: 1, openPriceCents: 1 }],
      paymentMethod: 'Cash',
    });

    expect(res.status).toBe(400);
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('rejects when the feature is off', async () => {
    getSettings.mockResolvedValue({ taxRateDefault: 0 });
    expect((await post('/api/orders', sale(250))).status).toBe(400);
  });

  it('rejects an open-price product with no amount', async () => {
    expect((await post('/api/orders', sale())).status).toBe(400);
  });
});

describe('POST /api/orders/quote with an open price', () => {
  it('prices the entered amount for an allowed register', async () => {
    const res = await post('/api/orders/quote', sale(250));

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ subtotal: 5, total: 5 });
  });

  it('rejects a register without the flag', async () => {
    getRegisters.mockResolvedValue([{ ...REGISTER, allowOpenPrice: false }]);
    expect((await post('/api/orders/quote', sale(250))).status).toBe(400);
  });
});

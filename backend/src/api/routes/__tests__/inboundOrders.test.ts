import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { ConflictError } from '../../../utils/errors';

/**
 * POST /api/inbound/orders through the real app: scope, feature switch, idempotent replay,
 * server-side pricing and the paid / unpaid / mismatch bookkeeping. The adapter is an in-memory
 * stand-in whose createOrder enforces the same (org, source, id) uniqueness the database index does.
 */

const KEY = 'spk_abcd1234_' + 'f'.repeat(64);
const HASH = bcrypt.hashSync(KEY, 4);

let orders: Array<Record<string, unknown>>;
let settings: Record<string, unknown>;
let keyScopes: string[];

const adapter = {
  getUserByEmail: vi.fn(),
  createAuditLog: vi.fn(),
  updateApiKeyLastUsed: vi.fn(async () => undefined),
  getApiKeyByPrefix: vi.fn(async () => ({ id: 'key-1', name: 'Shop', keyHash: HASH, scopes: keyScopes, isActive: true, expiresAt: null })),
  getSettings: async () => settings,
  getAllProducts: vi.fn(async () => ({ products: [], total: 0 })),
  findVariantsBySku: vi.fn(async (sku: string) => (sku === 'TEE-M' ? [{ productId: 'p1', variantId: 'v1' }] : sku === 'DUP' ? [{ productId: 'p1', variantId: 'v1' }, { productId: 'p2', variantId: 'v2' }] : [])),
  getCampaign: vi.fn(),
  getOrderByExternalId: vi.fn(async (org: string, source: string, id: string) => orders.find((o) => o.orgId === org && o.externalSource === source && o.externalId === id) ?? null),
  createOrder: vi.fn(async (o: Record<string, unknown>) => {
    if (orders.some((x) => x.orgId === o.orgId && x.externalSource === o.externalSource && x.externalId === o.externalId)) {
      throw new ConflictError('That external order was already received', 'DUPLICATE_EXTERNAL_ORDER');
    }
    const created = { ...o, id: `o${orders.length + 1}` };
    orders.push(created);
    return created;
  }),
};

vi.mock('../../../services/database', () => ({ default: { getAdapter: () => adapter } }));

// The catalog is priced elsewhere; here a line is always $10.00 plus $1.00 tax.
const priceCart = vi.fn(async (items: Array<{ productId: string; quantity: number }>) => ({
  items: items.map((i) => ({ productId: i.productId, quantity: i.quantity, unitPrice: 10, lineTotal: 10 * i.quantity })),
  taxLines: [], subtotal: 10, discountTotal: 0, taxTotal: 1, tip: 0, total: 11, appliedDiscounts: [], openPriceLines: [], loyaltyRedemption: null, netSalesCents: 1000,
}));
vi.mock('../../../services/cartPricing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/cartPricing')>()),
  priceCart: (...args: Parameters<typeof priceCart>) => priceCart(...args),
}));

const { default: app } = await import('../../../app');

const body = (extra: Record<string, unknown> = {}) => ({
  externalSource: 'shop',
  externalId: 'A-1',
  customer: { name: 'Ada', email: 'ada@example.com', phone: '(555) 010-2000' },
  lines: [{ sku: 'TEE-M', quantity: 1 }],
  paid: { amountCents: 1100, reference: 'ch_1' },
  ...extra,
});
const post = (payload: unknown) => request(app).post('/api/inbound/orders').set('X-API-Key', KEY).send(payload as object);

beforeEach(() => {
  vi.clearAllMocks();
  orders = [];
  settings = { features: { pickup: true } };
  keyScopes = ['orders:inbound'];
  adapter.createAuditLog.mockResolvedValue({});
});

describe('POST /api/inbound/orders', () => {
  it('creates a paid order priced by the server and records the external payment', async () => {
    const res = await post(body());

    expect(res.status).toBe(201);
    const [created] = adapter.createOrder.mock.calls[0];
    expect(created).toMatchObject({
      total: 11, externalSource: 'shop', externalId: 'A-1', fulfillmentStatus: 'SUBMITTED', paid: true,
      externalPaidCents: 1100, priceMismatch: false, paymentMethod: 'External (shop)',
      payments: [{ method: 'other', amount: 11, reference: 'ch_1' }],
      customerName: 'Ada', orgId: '00000000-0000-0000-0000-000000000001',
    });
    expect(created.pickupCode).toMatch(/^[A-HJKMNP-Z2-9]{6}$/);
    expect(adapter.createAuditLog).toHaveBeenCalled();
  });

  it('flags a mismatch when the sender charged a different amount and still prices from the catalog', async () => {
    const res = await post(body({ paid: { amountCents: 500, reference: 'ch_2' } }));

    expect(res.status).toBe(201);
    const [created] = adapter.createOrder.mock.calls[0];
    expect(created).toMatchObject({ total: 11, priceMismatch: true, externalPaidCents: 500, payments: [{ method: 'other', amount: 5, reference: 'ch_2' }] });
  });

  it('hands a donation to the pricer, which owns the cap and the feature switch, and never prices it itself', async () => {
    const res = await post(body({ donation: { amountCents: 500 } }));

    expect(res.status).toBe(201);
    expect(priceCart.mock.calls[0][3]).toEqual({ donation: { amountCents: 500 } });
  });

  it('accepts an order with only a donation, and refuses one with no lines and no donation (T-72)', async () => {
    const ok = await post(body({ lines: [], donation: { amountCents: 500 } }));
    expect(ok.status).toBe(201);
    expect(priceCart.mock.calls[0][0]).toEqual([]);
    expect(priceCart.mock.calls[0][3]).toEqual({ donation: { amountCents: 500 } });

    const empty = await post(body({ lines: [] }));
    expect(empty.status).toBe(400);
    expect(empty.body.error).toMatch(/at least one line/);
  });

  it('refuses a donation that is not whole cents or carries other keys', async () => {
    expect((await post(body({ donation: { amountCents: 0 } }))).status).toBe(400);
    expect((await post(body({ donation: { amountCents: 1.5 } }))).status).toBe(400);
    expect((await post(body({ donation: { amountCents: 100, totalCents: 1 } }))).status).toBe(400);
    expect(adapter.createOrder).not.toHaveBeenCalled();
  });

  it('takes an unpaid order for pay-at-pickup with no payment row', async () => {
    const res = await post(body({ paid: null }));

    expect(res.status).toBe(201);
    expect(adapter.createOrder.mock.calls[0][0]).toMatchObject({ paid: false, paymentMethod: 'Pay at pickup', payments: [], externalPaidCents: null, priceMismatch: false });
  });

  it('returns the original order with 200 when the same external id is posted again', async () => {
    const first = await post(body());
    const second = await post(body({ lines: [{ sku: 'TEE-M', quantity: 5 }] }));

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.data.id).toBe(first.body.data.id);
    expect(second.body.replayed).toBe(true);
    expect(adapter.createOrder).toHaveBeenCalledTimes(1);
  });

  it('returns the original when a concurrent request wins the unique index after the pre-check', async () => {
    orders.push({ id: 'won', orgId: '00000000-0000-0000-0000-000000000001', externalSource: 'shop', externalId: 'A-1' });
    adapter.getOrderByExternalId.mockResolvedValueOnce(null);

    const res = await post(body());

    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe('won');
  });

  it('refuses a user session and a key without the scope', async () => {
    keyScopes = ['read', 'write', 'admin'];
    const res = await post(body());
    const noKey = await request(app).post('/api/inbound/orders').send(body());

    expect(res.status).toBe(403);
    expect(noKey.status).toBe(401);
    expect(adapter.createOrder).not.toHaveBeenCalled();
  });

  it('gives an inbound-only key no read access to the rest of the API', async () => {
    const res = await request(app).get('/api/products').set('X-API-Key', KEY);

    expect(res.status).toBe(403);
  });

  it('is not found while the pickup feature is off', async () => {
    settings = { features: {} };

    expect((await post(body())).status).toBe(404);
    expect(adapter.createOrder).not.toHaveBeenCalled();
  });

  it('rejects unknown and ambiguous skus without creating anything', async () => {
    const unknown = await post(body({ lines: [{ sku: 'NOPE', quantity: 1 }] }));
    const ambiguous = await post(body({ lines: [{ sku: 'DUP', quantity: 1 }] }));

    expect(unknown.status).toBe(400);
    expect(ambiguous.status).toBe(400);
    expect(adapter.createOrder).not.toHaveBeenCalled();
  });

  it.each([
    ['a client price', { lines: [{ sku: 'TEE-M', quantity: 1, unitPriceCents: 1 }] }],
    ['an unknown top-level field', { total: 1 }],
    ['a line with both sku and productId', { lines: [{ sku: 'TEE-M', productId: 'p1', quantity: 1 }] }],
    ['no lines', { lines: [] }],
    ['too many lines', { lines: Array.from({ length: 51 }, () => ({ sku: 'TEE-M', quantity: 1 })) }],
    ['a zero quantity', { lines: [{ sku: 'TEE-M', quantity: 0 }] }],
    ['an over-long external id', { externalId: 'x'.repeat(129) }],
    ['a bad source', { externalSource: 'has space' }],
    ['a missing paid field', { paid: undefined }],
    ['a bad email', { customer: { email: 'nope' } }],
  ])('rejects %s', async (_name, extra) => {
    const res = await post(body(extra));

    expect(res.status).toBe(400);
    expect(adapter.createOrder).not.toHaveBeenCalled();
  });

  it('does not leak internals when the database fails', async () => {
    adapter.createOrder.mockRejectedValueOnce(new Error('connection to 10.0.0.5 refused'));

    const res = await post(body());

    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('10.0.0.5');
  });
});

describe('POST /api/inbound/orders with a campaign (T-70)', () => {
  const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
  const open = { id: CAMPAIGN, name: 'Bake Sale', startsOn: null, endsOn: null, goalCents: null, active: true };

  it('tags the order with an open campaign by id', async () => {
    adapter.getCampaign.mockResolvedValue(open);

    const res = await post(body({ campaignId: CAMPAIGN }));

    expect(res.status).toBe(201);
    expect(adapter.createOrder.mock.calls[0][0]).toMatchObject({ campaignId: CAMPAIGN });
  });

  it('tags nothing when none is given', async () => {
    const res = await post(body());

    expect(res.status).toBe(201);
    expect(adapter.createOrder.mock.calls[0][0]).toMatchObject({ campaignId: null });
    expect(adapter.getCampaign).not.toHaveBeenCalled();
  });

  it('refuses an unknown or a foreign campaign with a 400 and writes nothing', async () => {
    adapter.getCampaign.mockResolvedValue(null); // row-level security hides the other org's row

    for (const campaignId of [CAMPAIGN, 'not-a-uuid']) {
      const res = await post(body({ campaignId }));
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('Unknown campaign');
    }
    expect(adapter.createOrder).not.toHaveBeenCalled();
  });

  it('refuses an inactive campaign for a new order', async () => {
    adapter.getCampaign.mockResolvedValue({ ...open, active: false });

    const res = await post(body({ campaignId: CAMPAIGN }));

    expect(res.status).toBe(400);
    expect(adapter.createOrder).not.toHaveBeenCalled();
  });
});

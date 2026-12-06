import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

/**
 * Campaigns (T-70) through the real app: the admin routes, tagging at checkout (register default, cashier
 * override and clear, inactive refused, offline accepted, another org's id refused), the admin retag, the
 * register default, the reports and the journal column. The adapter is a mock.
 */
const getUserByEmail = vi.fn();
const getProductById = vi.fn();
const getSettings = vi.fn();
const createOrder = vi.fn();
const createAuditLog = vi.fn();
const getRegisterById = vi.fn();
const getRegisters = vi.fn();
const updateRegister = vi.fn();
const getOpenDrawerSession = vi.fn();
const getOpenShiftForRegister = vi.fn();
const getCampaign = vi.fn();
const listCampaigns = vi.fn();
const createCampaign = vi.fn();
const updateCampaign = vi.fn();
const deleteCampaign = vi.fn();
const setOrderCampaign = vi.fn();
const getCampaignTotals = vi.fn();
const getSalesTotals = vi.fn();
const getReturnsTotals = vi.fn();
const searchOrders = vi.fn();
const getJournalFacts = vi.fn();
const listAccountMappings = vi.fn();
const listTenderTypes = vi.fn(async () => []);

vi.mock('../../../services/database', () => ({
  default: {
    getAdapter: () => ({
      listLocationTimezones: async () => [], getUserByEmail, getProductById, getSettings, createOrder, createAuditLog, getRegisterById, getRegisters, updateRegister,
      getOpenDrawerSession, getOpenShiftForRegister, getCampaign, listCampaigns, createCampaign, updateCampaign, deleteCampaign,
      setOrderCampaign, getCampaignTotals, getSalesTotals, getReturnsTotals, searchOrders, getJournalFacts, listAccountMappings, listTenderTypes,
      listTaxClasses: async () => [],
      listTaxRates: async () => [],
      getOrderByIdempotencyKey: async () => null,
    }),
  },
}));

const { default: config } = await import('../../../config');
const { DEFAULT_ORG_ID } = await import('../../middleware/auth');
const { default: app } = await import('../../../app');

const CAMP = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const ORDER = '33333333-3333-4333-8333-333333333333';
const TEA = { id: 'p-tea', name: 'Tea', basePrice: 5, variants: [{ id: 'v1', stock: 100, enabled: true }] };
const CART = { items: [{ productId: 'p-tea', variantId: 'v1', quantity: 2 }] };
const REGISTER = {
  id: 'reg-1', orgId: DEFAULT_ORG_ID, displayCode: 'MAIN-01', registerNumber: 1,
  hasCashDrawer: true, acceptsCash: true, canRefund: true, status: 'active', defaultCampaignId: null as string | null,
};
const campaign = (over: Record<string, unknown> = {}) => ({
  id: CAMP, name: 'Bake Sale', startsOn: null, endsOn: null, goalCents: 50000, active: true, externalSource: null, externalId: null, ...over,
});

const auth = () => ({
  Authorization: `Bearer ${jwt.sign({ id: 'u1', email: 'a@example.com', roleIds: ['r1'] }, config.jwt.secret, { expiresIn: '1h' })}`,
});
const pay = (body: Record<string, unknown> = {}) =>
  request(app).post('/api/orders').set(auth()).send({ ...CART, paymentMethod: 'Cash', ...body });
const stored = () => createOrder.mock.calls[0][0];

beforeEach(() => {
  vi.clearAllMocks();
  getUserByEmail.mockResolvedValue({
    id: 'u1', email: 'a@example.com', status: 'active', orgId: DEFAULT_ORG_ID, roleIds: ['r1'],
    roles: [{ id: 'r1', name: 'Admin', systemRole: 'admin', permissions: {} }],
  });
  getProductById.mockResolvedValue(TEA);
  getSettings.mockResolvedValue({ taxRateDefault: 0, timezone: 'UTC', features: {}, config: {} });
  createAuditLog.mockResolvedValue({});
  getRegisters.mockResolvedValue([REGISTER]);
  getRegisterById.mockResolvedValue(REGISTER);
  getOpenDrawerSession.mockResolvedValue(null);
  getOpenShiftForRegister.mockResolvedValue(null);
  getCampaign.mockResolvedValue(null);
  createOrder.mockImplementation(async (order: Record<string, unknown>) => ({ id: 'o1', ...order }));
});

describe('tagging a sale at the register', () => {
  it('applies the register default while the campaign is open', async () => {
    getRegisters.mockResolvedValue([{ ...REGISTER, defaultCampaignId: CAMP }]);
    getCampaign.mockResolvedValue(campaign());

    const res = await pay();

    expect(res.status).toBe(201);
    expect(stored().campaignId).toBe(CAMP);
  });

  it('skips a default that has been deactivated or has ended, and still takes the sale', async () => {
    getRegisters.mockResolvedValue([{ ...REGISTER, defaultCampaignId: CAMP }]);

    for (const closed of [campaign({ active: false }), campaign({ endsOn: '2020-01-01' }), campaign({ startsOn: '2999-01-01' })]) {
      createOrder.mockClear();
      getCampaign.mockResolvedValue(closed);
      expect((await pay()).status).toBe(201);
      expect(stored().campaignId).toBeNull();
    }
  });

  it('lets the cashier pick another campaign or clear the default', async () => {
    getRegisters.mockResolvedValue([{ ...REGISTER, defaultCampaignId: CAMP }]);
    getCampaign.mockResolvedValue(campaign({ id: OTHER, name: 'Yard Sale' }));

    expect((await pay({ campaignId: OTHER })).status).toBe(201);
    expect(stored().campaignId).toBe(OTHER);

    createOrder.mockClear();
    expect((await pay({ campaignId: null })).status).toBe(201);
    expect(stored().campaignId).toBeNull();
  });

  it('refuses an inactive campaign for a new sale and writes no order', async () => {
    getCampaign.mockResolvedValue(campaign({ active: false }));

    const res = await pay({ campaignId: CAMP });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/not open/);
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('keeps the campaign of a queued sale rung offline even though it was deactivated since', async () => {
    getCampaign.mockResolvedValue(campaign({ active: false }));

    const res = await pay({ campaignId: CAMP, idempotencyKey: '44444444-4444-4444-8444-444444444444', offlineCreatedAt: Date.now() - 3_600_000 });

    expect(res.status).toBe(201);
    expect(stored().campaignId).toBe(CAMP);
  });

  it('refuses another org\'s campaign (hidden by row-level security) like an unknown one, offline too', async () => {
    getCampaign.mockResolvedValue(null);

    for (const extra of [{}, { offlineCreatedAt: Date.now() - 1000 }]) {
      const res = await pay({ campaignId: OTHER, ...extra });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('Unknown campaign');
    }
    expect((await pay({ campaignId: 'nonsense' })).body.error).toBe('Unknown campaign');
    expect(createOrder).not.toHaveBeenCalled();
  });
});

describe('/api/campaigns', () => {
  it('lists every campaign with its figures', async () => {
    listCampaigns.mockResolvedValue([campaign()]);
    getCampaignTotals.mockResolvedValue([
      { campaignId: CAMP, orderCount: 2, grossCents: 4000, netCents: 4000, donationCents: 1000, refundedCents: 0, donationRefundedCents: 0 },
    ]);

    const res = await request(app).get('/api/campaigns').set(auth());

    expect(res.status).toBe(200);
    expect(res.body.data[0]).toMatchObject({ orderCount: 2, net: 40, donations: 10, raised: 50, goalPercent: 10 });
    expect(getCampaignTotals).toHaveBeenCalledWith(null, undefined);
  });

  it('answers a server error when the lists cannot be read', async () => {
    listCampaigns.mockRejectedValue(new Error('db down'));

    expect((await request(app).get('/api/campaigns').set(auth())).status).toBe(500);
    expect((await request(app).get('/api/campaigns/open').set(auth())).status).toBe(500);
  });

  it('offers a register the open campaigns and its default only when that one is open', async () => {
    listCampaigns.mockResolvedValue([campaign(), campaign({ id: OTHER, name: 'Closed', active: false })]);
    getRegisters.mockResolvedValue([{ ...REGISTER, defaultCampaignId: CAMP }]);

    let res = await request(app).get('/api/campaigns/open').set(auth());
    expect(res.body.data).toEqual({ campaigns: [{ id: CAMP, name: 'Bake Sale' }], defaultCampaignId: CAMP });

    getRegisters.mockResolvedValue([{ ...REGISTER, defaultCampaignId: OTHER }]);
    res = await request(app).get('/api/campaigns/open').set(auth());
    expect(res.body.data.defaultCampaignId).toBeNull();
  });

  it('creates, edits and deletes, validating the body and auditing each write', async () => {
    createCampaign.mockResolvedValue(campaign());
    expect((await request(app).post('/api/campaigns').set(auth()).send({ name: 'Bake Sale', goalCents: 50000 })).status).toBe(201);
    expect(createCampaign).toHaveBeenCalledWith({ name: 'Bake Sale', goalCents: 50000 });

    for (const bad of [{ name: '' }, { name: 'x', goalCents: 0 }, { name: 'x', goalCents: 1.5 }, { name: 'x', startsOn: 'June' }]) {
      expect((await request(app).post('/api/campaigns').set(auth()).send(bad)).status).toBe(400);
    }

    getCampaign.mockResolvedValue(campaign());
    updateCampaign.mockResolvedValue(campaign({ active: false }));
    const patched = await request(app).patch(`/api/campaigns/${CAMP}`).set(auth()).send({ active: false });
    expect(patched.status).toBe(200);
    // Only what was sent is changed: no defaults are filled in.
    expect(updateCampaign).toHaveBeenCalledWith(CAMP, { active: false });

    deleteCampaign.mockResolvedValue('deleted');
    expect((await request(app).delete(`/api/campaigns/${CAMP}`).set(auth())).status).toBe(200);
    expect(createAuditLog.mock.calls.map(([e]) => e.action)).toEqual(['create', 'update', 'delete']);
  });

  it('will not delete a campaign that has sales', async () => {
    getCampaign.mockResolvedValue(campaign());
    deleteCampaign.mockResolvedValue('has_sales');

    const res = await request(app).delete(`/api/campaigns/${CAMP}`).set(auth());

    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/deactivate/);
  });

  it('answers 404 for another org\'s campaign on edit and delete, as for an unknown one', async () => {
    getCampaign.mockResolvedValue(null);

    expect((await request(app).patch(`/api/campaigns/${OTHER}`).set(auth()).send({ name: 'x' })).status).toBe(404);
    expect((await request(app).delete(`/api/campaigns/${OTHER}`).set(auth())).status).toBe(404);
    expect(updateCampaign).not.toHaveBeenCalled();
    expect(deleteCampaign).not.toHaveBeenCalled();
  });

  it('turns a duplicate name into the adapter\'s 409 and an end before the start into a 400', async () => {
    const { ConflictError } = await import('../../../utils/errors');
    createCampaign.mockRejectedValue(new ConflictError('A campaign with that name already exists'));

    expect((await request(app).post('/api/campaigns').set(auth()).send({ name: 'Dup' })).status).toBe(409);
    expect((await request(app).post('/api/campaigns').set(auth()).send({ name: 'x', startsOn: '2026-06-02', endsOn: '2026-06-01' })).status).toBe(400);
  });
});

describe('moving a sale to another campaign', () => {
  it('is an admin action audited with the old and new campaign', async () => {
    getCampaign.mockResolvedValue(campaign({ id: OTHER }));
    setOrderCampaign.mockResolvedValue({ before: CAMP, after: OTHER });

    const res = await request(app).patch(`/api/orders/${ORDER}/campaign`).set(auth()).send({ campaignId: OTHER });

    expect(res.status).toBe(200);
    expect(setOrderCampaign).toHaveBeenCalledWith(ORDER, OTHER);
    expect(createAuditLog.mock.calls[0][0]).toMatchObject({
      action: 'update', entity: 'order', entityId: ORDER, before: { campaignId: CAMP }, after: { campaignId: OTHER },
    });
  });

  it('clears the campaign with null, refuses a missing body and another org\'s campaign', async () => {
    setOrderCampaign.mockResolvedValue({ before: CAMP, after: null });
    expect((await request(app).patch(`/api/orders/${ORDER}/campaign`).set(auth()).send({ campaignId: null })).status).toBe(200);
    expect((await request(app).patch(`/api/orders/${ORDER}/campaign`).set(auth()).send({})).status).toBe(400);

    getCampaign.mockResolvedValue(null);
    const res = await request(app).patch(`/api/orders/${ORDER}/campaign`).set(auth()).send({ campaignId: OTHER });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Unknown campaign');
  });
});

describe('a register\'s default campaign', () => {
  it('is set through the register update, checked against this org\'s campaigns, and can be cleared', async () => {
    getCampaign.mockResolvedValue(campaign());
    updateRegister.mockResolvedValue({ ...REGISTER, defaultCampaignId: CAMP });

    const set = await request(app).patch('/api/registers/reg-1').set(auth()).send({ defaultCampaignId: CAMP });
    expect(set.status).toBe(200);
    expect(updateRegister).toHaveBeenCalledWith('reg-1', { default_campaign_id: CAMP });

    updateRegister.mockClear();
    await request(app).patch('/api/registers/reg-1').set(auth()).send({ defaultCampaignId: null });
    expect(updateRegister).toHaveBeenCalledWith('reg-1', { default_campaign_id: null });

    getCampaign.mockResolvedValue(null);
    updateRegister.mockClear();
    const refused = await request(app).patch('/api/registers/reg-1').set(auth()).send({ defaultCampaignId: OTHER });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe('Unknown campaign');
    expect(updateRegister).not.toHaveBeenCalled();
  });
});

describe('reports', () => {
  it('reports each campaign over a range, and one campaign when asked', async () => {
    listCampaigns.mockResolvedValue([campaign()]);
    getCampaignTotals.mockResolvedValue([]);
    getCampaign.mockResolvedValue(campaign());

    const res = await request(app).get('/api/reports/campaigns?from=2026-06-01&to=2026-06-30').set(auth());
    expect(res.status).toBe(200);
    expect(res.body.data.campaigns).toHaveLength(1);
    expect(getCampaignTotals).toHaveBeenCalledWith({ from: Date.parse('2026-06-01T00:00:00Z'), to: Date.parse('2026-06-30T23:59:59.999Z') }, undefined);

    await request(app).get(`/api/reports/campaigns?campaignId=${CAMP}`).set(auth());
    expect(getCampaignTotals.mock.calls[1][1]).toBe(CAMP);
  });

  it('serves the campaign report as CSV', async () => {
    listCampaigns.mockResolvedValue([campaign()]);
    getCampaignTotals.mockResolvedValue([
      { campaignId: CAMP, orderCount: 1, grossCents: 1000, netCents: 1000, donationCents: 500, refundedCents: 0, donationRefundedCents: 0 },
    ]);

    const res = await request(app).get('/api/reports/campaigns.csv').set(auth());

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.text).toBe('Campaign,Orders,Gross sales,Refunds,Net sales,Donations,Raised,Goal\r\nBake Sale,1,10.00,0.00,10.00,5.00,15.00,500.00\r\n');
  });

  it('refuses another org\'s campaign id on the campaign report and the sales summary', async () => {
    getCampaign.mockResolvedValue(null);

    for (const url of [`/api/reports/campaigns?campaignId=${OTHER}`, `/api/reports/campaigns.csv?campaignId=${OTHER}`, `/api/reports/sales-summary?campaignId=${OTHER}`]) {
      const res = await request(app).get(url).set(auth());
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('Unknown campaign');
    }
  });

  it('narrows the sales summary to a campaign, its refunds with it', async () => {
    getCampaign.mockResolvedValue(campaign());
    getSalesTotals.mockResolvedValue({ orderCount: 1, gross: 10, discounts: 0, tax: 0, net: 10, tips: 0, donations: 0 });
    getReturnsTotals.mockResolvedValue({ returnCount: 0, refunded: 0, pendingCount: 0, pendingAmount: 0, donationRefunded: 0 });

    const res = await request(app).get(`/api/reports/sales-summary?campaignId=${CAMP}`).set(auth());

    expect(res.status).toBe(200);
    expect(getSalesTotals.mock.calls[0][1]).toMatchObject({ campaignId: CAMP });
    expect(getReturnsTotals.mock.calls[0][1]).toMatchObject({ campaignId: CAMP });
  });

  it('narrows the orders list to a campaign', async () => {
    getCampaign.mockResolvedValue(campaign());
    searchOrders.mockResolvedValue([]);

    expect((await request(app).get(`/api/receipts/search?campaignId=${CAMP}`).set(auth())).status).toBe(200);
    expect(searchOrders.mock.calls[0][0]).toMatchObject({ campaignId: CAMP });

    getCampaign.mockResolvedValue(null);
    expect((await request(app).get(`/api/receipts/search?campaignId=${OTHER}`).set(auth())).status).toBe(400);
  });
});

describe('the journal exports', () => {
  const T = Date.parse('2026-06-10T15:00:00Z');
  const facts = [
    { ts: T, kind: 'revenue', ref: 'Food', cents: 1000, campaign: 'Bake Sale' },
    { ts: T, kind: 'tender', ref: 'cash', cents: 1000, campaign: 'Bake Sale' },
    { ts: T, kind: 'revenue', ref: 'Food', cents: 500, campaign: '' },
    { ts: T, kind: 'tender', ref: 'cash', cents: 500, campaign: '' },
  ];

  beforeEach(() => {
    getJournalFacts.mockResolvedValue(facts);
    listAccountMappings.mockResolvedValue([]);
  });
  const get = (path: string, extra = '') => request(app).get(`/api/admin/accounting/${path}?from=2026-06-10&to=2026-06-10${extra}`).set(auth());

  it('keeps every file as it was unless a campaign column is asked for', async () => {
    const csv = await get('journal.csv');
    expect(csv.text.split('\r\n')[0]).toBe('Date,Account,Description,Debit,Credit');
    // One line per source for the day: the campaigns are not split out.
    expect(csv.text.split('\r\n').filter((l) => l.includes('Sales'))).toHaveLength(1);
  });

  it('splits lines per campaign, each campaign balancing, when asked', async () => {
    const csv = await get('journal.csv', '&campaigns=1');
    expect(csv.status).toBe(200);
    expect(csv.text.split('\r\n')[0]).toBe('Date,Account,Description,Debit,Credit,Campaign');
    expect(csv.text).toContain('Sales: Food,,10.00,Bake Sale');
    expect(csv.text).toContain('Sales: Food,,5.00,\r\n');
  });

  it('puts the campaign in the QuickBooks class, the IIF class and the Xero tracking category', async () => {
    const q = (format: string) => request(app).get(`/api/admin/accounting/journal.${format}?from=2026-06-10&to=2026-06-10&campaigns=1`).set(auth());

    const qbo = (await q('qbo')).text.split('\r\n');
    expect(qbo[0]).toBe('*JournalNo,*JournalDate,*AccountName,*Debits,*Credits,Description,Name,Currency,Location,Class');
    expect(qbo.some((l) => l.endsWith(',,,,Bake Sale'))).toBe(true);

    const iif = (await q('iif')).text.split('\r\n');
    expect(iif[0]).toBe('!TRNS\tTRNSTYPE\tDATE\tACCNT\tAMOUNT\tMEMO\tCLASS');
    expect(iif.some((l) => l.endsWith('\tBake Sale'))).toBe(true);

    const xero = (await q('xero')).text.split('\r\n');
    expect(xero[0]).toBe('*Narration,*Date,Description,*AccountCode,*Amount,TrackingName1,TrackingOption1');
    expect(xero.some((l) => l.endsWith(',Campaign,Bake Sale'))).toBe(true);
    // A line with no campaign has no tracking category either.
    expect(xero.some((l) => l.endsWith(',,'))).toBe(true);
  });

  it('refuses a campaigns value other than 1', async () => {
    expect((await request(app).get('/api/admin/accounting/journal.csv?from=2026-06-10&to=2026-06-10&campaigns=yes').set(auth())).status).toBe(400);
  });
});

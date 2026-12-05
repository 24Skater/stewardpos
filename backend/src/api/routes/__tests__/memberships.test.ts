import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

/**
 * Membership routes with the adapter mocked: permissions, request validation, and that money leaves as
 * dollars. Billing itself is proven against a real database in services/__tests__/memberships.test.ts.
 */
const getUserByEmail = vi.fn();
const listMembershipPlans = vi.fn();
const getMembershipPlan = vi.fn();
const createMembershipPlan = vi.fn();
const updateMembershipPlan = vi.fn();
const listSubscriptions = vi.fn();
const getSubscription = vi.fn();
const createSubscription = vi.fn();
const changeSubscriptionStatus = vi.fn();
const renewSubscription = vi.fn();
const getCustomerById = vi.fn();
const getInvoice = vi.fn();
const recordInvoicePayment = vi.fn();
const claimSubscriptionReminder = vi.fn();
const createAuditLog = vi.fn();
const getSettings = vi.fn();
const getTenderType = vi.fn();

vi.mock('../../../services/database', () => ({
  default: {
    getAdapter: () => ({
      getUserByEmail, listMembershipPlans, getMembershipPlan, createMembershipPlan, updateMembershipPlan,
      listSubscriptions, getSubscription, createSubscription, changeSubscriptionStatus, renewSubscription,
      getCustomerById, getInvoice, recordInvoicePayment, claimSubscriptionReminder, createAuditLog, getSettings, getTenderType,
    }),
  },
}));

const { default: config } = await import('../../../config');
const { default: app } = await import('../../../app');

const ID = '11111111-1111-4111-8111-111111111111';
const CUSTOMER = '22222222-2222-4222-8222-222222222222';
const PLAN = { id: ID, name: 'Family', priceCents: 5000, interval: 'month', benefits: {}, active: true };
const SUB = {
  id: ID, customerId: CUSTOMER, customerName: 'Ada', customerEmail: 'ada@example.com', customerPhone: null,
  planId: ID, planName: 'Family', priceCents: 5000, interval: 'month', status: 'active',
  currentPeriodStart: '2026-03-01', nextRenewalAt: '2026-04-01', paymentMode: 'manual', lastReminder: null,
  latestInvoiceId: null, latestInvoicePaid: false,
};

const auth = () => ({ Authorization: `Bearer ${jwt.sign({ id: 'u1', email: 'a@example.com', roleIds: ['r1'] }, config.jwt.secret, { expiresIn: '1h' })}` });
const actor = (permissions: Record<string, unknown>) => ({
  id: 'u1', email: 'a@example.com', status: 'active', orgId: '00000000-0000-0000-0000-000000000001', roleIds: ['r1'],
  roles: [{ id: 'r1', name: 'Desk', systemRole: 'standard', permissions }],
});
const base = '/api/admin/memberships';

beforeEach(() => {
  vi.clearAllMocks();
  getUserByEmail.mockResolvedValue(actor({ services: { read: true, write: true } }));
  listMembershipPlans.mockResolvedValue([PLAN]);
  createMembershipPlan.mockResolvedValue(PLAN);
  updateMembershipPlan.mockResolvedValue({ ...PLAN, active: false });
  listSubscriptions.mockResolvedValue([SUB]);
  getSubscription.mockResolvedValue(SUB);
  getMembershipPlan.mockResolvedValue(PLAN);
  getCustomerById.mockResolvedValue({ id: CUSTOMER });
  createSubscription.mockResolvedValue({ ...SUB, nextRenewalAt: '2026-03-01' });
  renewSubscription.mockResolvedValue({ invoice: { id: 'i1', totalCents: 5000 }, subscription: { ...SUB, latestInvoiceId: 'i1' } });
  changeSubscriptionStatus.mockImplementation(async (_id, change) => ({ ...SUB, status: change.to }));
  claimSubscriptionReminder.mockResolvedValue(false);
  createAuditLog.mockResolvedValue({});
  getSettings.mockResolvedValue({ timezone: 'UTC' });
});

describe('permissions', () => {
  it('needs services.read to look and services.write to change', async () => {
    getUserByEmail.mockResolvedValue(actor({ services: { read: true, write: false } }));
    expect((await request(app).get(`${base}/plans`).set(auth())).status).toBe(200);
    expect((await request(app).get(`${base}/subscriptions`).set(auth())).status).toBe(200);
    expect((await request(app).post(`${base}/plans`).set(auth()).send({})).status).toBe(403);
    expect((await request(app).post(`${base}/subscriptions/${ID}/cancel`).set(auth())).status).toBe(403);

    getUserByEmail.mockResolvedValue(actor({}));
    expect((await request(app).get(`${base}/plans`).set(auth())).status).toBe(403);
    expect((await request(app).get(`${base}/plans`)).status).toBe(401);
  });
});

describe('plans', () => {
  it('lists and creates plans with the price in dollars', async () => {
    const list = await request(app).get(`${base}/plans`).set(auth());
    expect(list.body.data[0]).toMatchObject({ name: 'Family', price: 50, interval: 'month' });
    expect(list.body.data[0]).not.toHaveProperty('priceCents');

    const created = await request(app).post(`${base}/plans`).set(auth())
      .send({ name: ' Family ', priceCents: 5000, interval: 'month', benefits: { discountBps: 500 } });
    expect(created.status).toBe(201);
    expect(createMembershipPlan).toHaveBeenCalledWith({ name: 'Family', priceCents: 5000, interval: 'month', benefits: { discountBps: 500 }, active: true });
  });

  it('rejects a bad plan', async () => {
    const post = (body: object) => request(app).post(`${base}/plans`).set(auth()).send(body);
    expect((await post({ name: 'x', priceCents: 0, interval: 'month' })).status).toBe(400);
    expect((await post({ name: 'x', priceCents: 5.5, interval: 'month' })).status).toBe(400);
    expect((await post({ name: 'x', priceCents: 100, interval: 'week' })).status).toBe(400);
    expect((await post({ name: 'x', priceCents: 100, interval: 'year', benefits: { secret: 1 } })).status).toBe(400);
    expect((await post({ name: 'x', priceCents: 100, interval: 'year', benefits: { discountBps: 20000 } })).status).toBe(400);
  });

  it('updates a plan and 404s a missing one', async () => {
    const ok = await request(app).put(`${base}/plans/${ID}`).set(auth()).send({ active: false });
    expect(ok.body.data.active).toBe(false);
    expect(updateMembershipPlan).toHaveBeenCalledWith(ID, { active: false });

    updateMembershipPlan.mockResolvedValueOnce(null);
    expect((await request(app).put(`${base}/plans/${ID}`).set(auth()).send({ name: 'x' })).status).toBe(404);
    expect((await request(app).put(`${base}/plans/nope`).set(auth()).send({})).status).toBe(400);
  });
});

describe('subscriptions', () => {
  it('lists without contact details and filters by customer and status', async () => {
    const res = await request(app).get(`${base}/subscriptions?customerId=${CUSTOMER}&status=past_due`).set(auth());
    expect(listSubscriptions).toHaveBeenCalledWith({ customerId: CUSTOMER, status: 'past_due' });
    expect(res.body.data[0]).toMatchObject({ planName: 'Family', price: 50, status: 'active' });
    expect(res.body.data[0]).not.toHaveProperty('customerEmail');
    expect((await request(app).get(`${base}/subscriptions?status=bogus`).set(auth())).status).toBe(400);
  });

  it('enrols a customer and bills the first period', async () => {
    const res = await request(app).post(`${base}/subscriptions`).set(auth()).send({ customerId: CUSTOMER, planId: ID });
    expect(res.status).toBe(201);
    expect(res.body.data.latestInvoiceId).toBe('i1');
    expect((await request(app).post(`${base}/subscriptions`).set(auth()).send({ customerId: CUSTOMER })).status).toBe(400);
  });

  it.each(['pause', 'resume', 'cancel'])('%s moves the subscription and refuses an impossible move', async (action) => {
    getSubscription.mockResolvedValue({ ...SUB, status: action === 'resume' ? 'paused' : 'active' });
    const ok = await request(app).post(`${base}/subscriptions/${ID}/${action}`).set(auth());
    expect(ok.status).toBe(200);

    changeSubscriptionStatus.mockResolvedValueOnce(null);
    expect((await request(app).post(`${base}/subscriptions/${ID}/${action}`).set(auth())).status).toBe(409);
    getSubscription.mockResolvedValueOnce(null);
    expect((await request(app).post(`${base}/subscriptions/${ID}/${action}`).set(auth())).status).toBe(404);
  });

  it('takes payment through the invoice payment path', async () => {
    getSubscription.mockResolvedValue({ ...SUB, latestInvoiceId: 'i1' });
    getInvoice.mockResolvedValue({ id: 'i1', status: 'sent', totalCents: 5000, paidCents: 0, balanceCents: 5000 });
    recordInvoicePayment.mockResolvedValue({ invoice: { id: 'i1' }, payment: { id: 'p1' }, paidInFull: true });

    const res = await request(app).post(`${base}/subscriptions/${ID}/payments`).set(auth()).send({ method: 'cash' });

    expect(res.status).toBe(201);
    expect(recordInvoicePayment).toHaveBeenCalledWith(expect.objectContaining({ invoiceId: 'i1', method: 'cash', amountCents: 5000 }));
    expect((await request(app).post(`${base}/subscriptions/${ID}/payments`).set(auth()).send({ method: 'gift_card' })).status).toBe(400);
  });

  it('takes a manual payment in a shop-defined payment type, with its reference rules', async () => {
    const TYPE = '22222222-2222-4222-8222-222222222222';
    const check = { id: TYPE, name: 'Check', enabled: true, sortOrder: 1, referenceMode: 'required', referenceLabel: 'Check #' };
    getSubscription.mockResolvedValue({ ...SUB, latestInvoiceId: 'i1' });
    getInvoice.mockResolvedValue({ id: 'i1', status: 'sent', totalCents: 5000, paidCents: 0, balanceCents: 5000 });
    recordInvoicePayment.mockResolvedValue({ invoice: { id: 'i1' }, payment: { id: 'p1' }, paidInFull: true });
    const pay = (body: object) => request(app).post(`${base}/subscriptions/${ID}/payments`).set(auth()).send(body);

    getTenderType.mockResolvedValue(check);
    expect((await pay({ method: 'custom', tenderTypeId: TYPE })).status).toBe(400);
    expect(recordInvoicePayment).not.toHaveBeenCalled();

    expect((await pay({ method: 'custom', tenderTypeId: TYPE, reference: '1042' })).status).toBe(201);
    expect(recordInvoicePayment).toHaveBeenCalledWith(expect.objectContaining({ method: 'custom', tenderTypeId: TYPE, tenderName: 'Check', reference: '1042', amountCents: 5000 }));

    getTenderType.mockResolvedValue(null);
    expect((await pay({ method: 'custom', tenderTypeId: TYPE, reference: '1' })).status).toBe(400);
    getTenderType.mockResolvedValue({ ...check, enabled: false });
    expect((await pay({ method: 'custom', tenderTypeId: TYPE, reference: '1' })).status).toBe(400);
  });

  it('says there is nothing to pay before the first renewal', async () => {
    const res = await request(app).post(`${base}/subscriptions/${ID}/payments`).set(auth()).send({ method: 'cash' });
    expect(res.status).toBe(409);
  });
});

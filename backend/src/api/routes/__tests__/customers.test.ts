import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

/**
 * Customer routes: validation, permissions, and the delete paths.
 *
 * Deleting a customer is the interesting part. It can fail on a foreign key —
 * they have orders, quotes, or returns — and the route turns that into an
 * explanation rather than a 500, because "cannot delete" with no reason leaves
 * a shop nothing to act on.
 */
const getUserByEmail = vi.fn();
const getAllCustomers = vi.fn();
const getCustomerById = vi.fn();
const createCustomer = vi.fn();
const updateCustomer = vi.fn();
const deleteCustomer = vi.fn();
const archiveCustomer = vi.fn();
const permanentDeleteCustomer = vi.fn();
const createAuditLog = vi.fn();
const listSmsConsent = vi.fn();
const setSmsConsent = vi.fn();
const getSmsConsent = vi.fn();
const listSubscriptions = vi.fn();
const listBenefitUsage = vi.fn();
const getMembershipCreditCents = vi.fn();

vi.mock('../../../services/database', () => ({
  default: {
    getAdapter: () => ({
      getUserByEmail,
      getAllCustomers,
      getCustomerById,
      createCustomer,
      updateCustomer,
      deleteCustomer,
      archiveCustomer,
      permanentDeleteCustomer,
      createAuditLog,
      listSmsConsent,
      setSmsConsent,
      getSmsConsent,
      listSubscriptions,
      listBenefitUsage,
      getMembershipCreditCents,
    }),
  },
}));

const { default: config } = await import('../../../config');
const { default: app } = await import('../../../app');

const BUYER = { id: 'c1', name: 'Ada Lovelace', email: 'ada@example.com' };

function token(): string {
  return jwt.sign({ id: 'u1', email: 'admin@example.com', roleIds: ['r1'] }, config.jwt.secret, {
    expiresIn: '1h',
  });
}

function actor(permissions: Record<string, unknown>) {
  return {
    id: 'u1',
    email: 'admin@example.com',
    status: 'active',
    orgId: '00000000-0000-0000-0000-000000000001',
    roleIds: ['r1'],
    roles: [{ id: 'r1', name: 'Desk', systemRole: 'standard', permissions }],
  };
}

const auth = () => ({ Authorization: `Bearer ${token()}` });

beforeEach(() => {
  vi.clearAllMocks();
  getUserByEmail.mockResolvedValue(actor({ customers: { read: true, write: true, delete: true } }));
  getAllCustomers.mockResolvedValue([BUYER]);
  getCustomerById.mockResolvedValue(BUYER);
  createCustomer.mockResolvedValue(BUYER);
  updateCustomer.mockResolvedValue(BUYER);
  deleteCustomer.mockResolvedValue(true);
  archiveCustomer.mockResolvedValue({ ...BUYER, archived: true });
  permanentDeleteCustomer.mockResolvedValue(true);
  createAuditLog.mockResolvedValue({});
  listSmsConsent.mockResolvedValue([]);
  setSmsConsent.mockResolvedValue(undefined);
  getSmsConsent.mockResolvedValue(null);
  listSubscriptions.mockResolvedValue([]);
  listBenefitUsage.mockResolvedValue([]);
  getMembershipCreditCents.mockResolvedValue(0);
});

describe('GET /api/customers', () => {
  it('lists them', async () => {
    const response = await request(app).get('/api/customers').set(auth());

    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(1);
  });

  it('needs customers.read', async () => {
    getUserByEmail.mockResolvedValue(actor({ customers: { read: false } }));

    expect((await request(app).get('/api/customers').set(auth())).status).toBe(403);
  });
});

describe('GET /api/customers/:id', () => {
  it('returns one', async () => {
    expect((await request(app).get('/api/customers/c1').set(auth())).body.data.id).toBe('c1');
  });

  it('404s when there is none', async () => {
    getCustomerById.mockResolvedValue(null);

    expect((await request(app).get('/api/customers/nope').set(auth())).status).toBe(404);
  });
});

describe('POST /api/customers', () => {
  it('creates one', async () => {
    const response = await request(app)
      .post('/api/customers')
      .set(auth())
      .send({ name: 'Ada Lovelace', email: 'ada@example.com' });

    expect(response.status).toBe(201);
    expect(createCustomer).toHaveBeenCalledWith(expect.objectContaining({ name: 'Ada Lovelace' }));
  });

  it('requires a name', async () => {
    const response = await request(app).post('/api/customers').set(auth()).send({ email: 'a@b.com' });

    expect(response.status).toBe(400);
    expect(createCustomer).not.toHaveBeenCalled();
  });

  it('rejects a malformed email', async () => {
    const response = await request(app)
      .post('/api/customers')
      .set(auth())
      .send({ name: 'Ada', email: 'not-an-address' });

    expect(response.status).toBe(400);
  });

  it('accepts an empty email, which is not the same as a bad one', async () => {
    // A walk-in customer has a name and no address; refusing that would make
    // the field mandatory in practice.
    const response = await request(app)
      .post('/api/customers')
      .set(auth())
      .send({ name: 'Walk In', email: '' });

    expect(response.status).toBe(201);
  });

  it('needs customers.write', async () => {
    getUserByEmail.mockResolvedValue(actor({ customers: { read: true, write: false } }));

    expect(
      (await request(app).post('/api/customers').set(auth()).send({ name: 'Ada' })).status
    ).toBe(403);
  });
});

describe('PUT /api/customers/:id', () => {
  it('updates only what was sent', async () => {
    await request(app).put('/api/customers/c1').set(auth()).send({ phone: '(202) 555-0100' });

    expect(updateCustomer).toHaveBeenCalledWith('c1', expect.objectContaining({ phone: '2025550100' }));
  });

  it('refuses a phone that is not 10 digits', async () => {
    expect((await request(app).put('/api/customers/c1').set(auth()).send({ phone: '555-0100' })).status).toBe(400);
    expect(updateCustomer).not.toHaveBeenCalled();
  });

  it('404s for one that does not exist', async () => {
    updateCustomer.mockResolvedValue(null);

    expect(
      (await request(app).put('/api/customers/nope').set(auth()).send({ phone: '2025550100' })).status
    ).toBe(404);
  });
});

describe('DELETE /api/customers/:id', () => {
  it('deletes one', async () => {
    expect((await request(app).delete('/api/customers/c1').set(auth())).status).toBe(200);
  });

  it('404s when there is nothing to delete', async () => {
    deleteCustomer.mockResolvedValue(false);

    expect((await request(app).delete('/api/customers/c1').set(auth())).status).toBe(404);
  });

  it('explains a foreign-key refusal instead of returning a 500', async () => {
    // "Cannot delete" with no reason leaves a shop nothing to act on; naming
    // the related records tells them what to clear first.
    const violation = Object.assign(new Error('foreign key constraint'), {
      code: '23503',
      constraint: 'orders_customer_id_fkey',
    });
    deleteCustomer.mockRejectedValue(violation);

    const response = await request(app).delete('/api/customers/c1').set(auth());

    expect(response.status).toBeLessThan(500);
    expect(response.body.error).toMatch(/orders/i);
  });

  it('needs customers.delete, not merely write', async () => {
    getUserByEmail.mockResolvedValue(actor({ customers: { read: true, write: true, delete: false } }));

    expect((await request(app).delete('/api/customers/c1').set(auth())).status).toBe(403);
    expect(deleteCustomer).not.toHaveBeenCalled();
  });
});

describe('POST /api/customers/:id/archive', () => {
  it('archives rather than deleting, so the history survives', async () => {
    const response = await request(app).post('/api/customers/c1/archive').set(auth());

    expect(response.status).toBe(200);
    // Records who archived it, which is the point of archiving over deleting.
    expect(archiveCustomer).toHaveBeenCalledWith('c1', 'u1', undefined);
  });

  it('records the reason when one is given', async () => {
    await request(app).post('/api/customers/c1/archive').set(auth()).send({ reason: 'moved away' });

    expect(archiveCustomer).toHaveBeenCalledWith('c1', 'u1', 'moved away');
  });

  it('404s for one that does not exist', async () => {
    getCustomerById.mockResolvedValue(null);

    expect((await request(app).post('/api/customers/nope/archive').set(auth())).status).toBe(404);
    expect(archiveCustomer).not.toHaveBeenCalled();
  });
});

describe('SMS opt-out on the customer form', () => {
  const WITH_PHONE = { ...BUYER, phone: '5551234567' };

  it('marks only opted-out phones on the list', async () => {
    getAllCustomers.mockResolvedValue([WITH_PHONE, { ...BUYER, id: 'c2', phone: '5559999999' }]);
    listSmsConsent.mockResolvedValue([
      { phone: '5551234567', status: 'opted_in' },
      { phone: '5559999999', status: 'opted_out' },
    ]);
    const res = await request(app).get('/api/customers').set(auth());
    expect(res.status).toBe(200);
    expect(res.body.data.map((c: { smsOptedOut: boolean }) => c.smsOptedOut)).toEqual([false, true]);
  });

  it('records an opt-out when ticked, on create and update', async () => {
    createCustomer.mockResolvedValue(WITH_PHONE);
    updateCustomer.mockResolvedValue(WITH_PHONE);
    await request(app).post('/api/customers').set(auth()).send({ name: 'Ada', phone: '555-123-4567', smsOptedOut: true });
    await request(app).put('/api/customers/c1').set(auth()).send({ smsOptedOut: true });
    expect(setSmsConsent.mock.calls).toEqual([
      ['5551234567', 'opted_out', 'customer_form'],
      ['5551234567', 'opted_out', 'customer_form'],
    ]);
    expect(createCustomer.mock.calls[0][0]).not.toHaveProperty('smsOptedOut');
  });

  it('unticking clears an existing opt-out but writes nothing for a number never opted out', async () => {
    updateCustomer.mockResolvedValue(WITH_PHONE);
    getSmsConsent.mockResolvedValueOnce('opted_out');
    await request(app).put('/api/customers/c1').set(auth()).send({ smsOptedOut: false });
    expect(setSmsConsent.mock.calls).toEqual([['5551234567', 'opted_in', 'customer_form']]);

    setSmsConsent.mockClear();
    await request(app).put('/api/customers/c1').set(auth()).send({ smsOptedOut: false });
    expect(setSmsConsent).not.toHaveBeenCalled();
  });

  it('records nothing without a phone or when the field is absent', async () => {
    await request(app).post('/api/customers').set(auth()).send({ name: 'Ada', smsOptedOut: true });
    createCustomer.mockResolvedValue(WITH_PHONE);
    await request(app).post('/api/customers').set(auth()).send({ name: 'Ada', phone: '5551234567' });
    expect(setSmsConsent).not.toHaveBeenCalled();
  });
});

describe('GET /api/customers/:id/membership', () => {
  const ID = '11111111-1111-4111-8111-111111111111';

  it('names the active plan and the prepaid credit', async () => {
    listSubscriptions.mockResolvedValue([{ id: 's1', planName: 'Gold', currentPeriodStart: '2026-03-01', benefits: {} }]);
    getMembershipCreditCents.mockResolvedValue(1500);
    const response = await request(app).get(`/api/customers/${ID}/membership`).set(auth());
    expect(response.body.data).toEqual({ planName: 'Gold', creditCents: 1500 });
    expect(listSubscriptions).toHaveBeenCalledWith({ customerId: ID, status: 'active' });
  });

  it('is null for a customer without an active membership', async () => {
    const response = await request(app).get(`/api/customers/${ID}/membership`).set(auth());
    expect(response.status).toBe(200);
    expect(response.body.data).toBeNull();
    expect(getMembershipCreditCents).not.toHaveBeenCalled();
  });

  it('needs customers.read', async () => {
    getUserByEmail.mockResolvedValue(actor({ customers: { read: false } }));
    expect((await request(app).get(`/api/customers/${ID}/membership`).set(auth())).status).toBe(403);
  });
});

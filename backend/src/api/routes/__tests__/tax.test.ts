import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

/** Tax setup routes: validation, 404s, audit entities and the permission gate. */
const getUserByEmail = vi.fn();
const createAuditLog = vi.fn();
const listTaxJurisdictions = vi.fn();
const createTaxJurisdiction = vi.fn();
const updateTaxJurisdiction = vi.fn();
const deleteTaxJurisdiction = vi.fn();
const listTaxRates = vi.fn();
const createTaxRate = vi.fn();
const updateTaxRate = vi.fn();
const deleteTaxRate = vi.fn();
const listTaxClasses = vi.fn();
const createTaxClass = vi.fn();
const updateTaxClass = vi.fn();
const deleteTaxClass = vi.fn();

vi.mock('../../../services/database', () => ({
  default: {
    getAdapter: () => ({
      getUserByEmail,
      createAuditLog,
      listTaxJurisdictions,
      createTaxJurisdiction,
      updateTaxJurisdiction,
      deleteTaxJurisdiction,
      listTaxRates,
      createTaxRate,
      updateTaxRate,
      deleteTaxRate,
      listTaxClasses,
      createTaxClass,
      updateTaxClass,
      deleteTaxClass,
    }),
  },
}));

const { default: config } = await import('../../../config');
const { default: app } = await import('../../../app');

const JUR = { id: 'j1', name: 'State' };
const RATE = { id: 'r1', jurisdictionId: 'j1', name: 'Sales', rateBps: 825, active: true };
const CLASS = { id: 'c1', name: 'Standard', kind: 'rates', rateIds: ['r1'] };

const auth = () => ({
  Authorization: `Bearer ${jwt.sign({ id: 'u1', email: 'a@example.com', roleIds: ['r1'] }, config.jwt.secret, { expiresIn: '1h' })}`,
});

function userWith(permissions: Record<string, unknown>, systemRole?: string) {
  getUserByEmail.mockResolvedValue({
    id: 'u1',
    email: 'a@example.com',
    status: 'active',
    orgId: '00000000-0000-0000-0000-000000000001',
    roleIds: ['r1'],
    roles: [{ id: 'r1', name: 'Role', systemRole, permissions }],
  });
}

beforeEach(() => {
  [
    getUserByEmail, createAuditLog, listTaxJurisdictions, createTaxJurisdiction, updateTaxJurisdiction,
    deleteTaxJurisdiction, listTaxRates, createTaxRate, updateTaxRate, deleteTaxRate, listTaxClasses,
    createTaxClass, updateTaxClass, deleteTaxClass,
  ].forEach((m) => {
    m.mockReset();
  });
  userWith({ settings: { read: true, write: true } }, 'admin');
  createAuditLog.mockResolvedValue({});
  listTaxJurisdictions.mockResolvedValue([JUR]);
  createTaxJurisdiction.mockResolvedValue(JUR);
  updateTaxJurisdiction.mockResolvedValue(JUR);
  deleteTaxJurisdiction.mockResolvedValue(true);
  listTaxRates.mockResolvedValue([RATE]);
  createTaxRate.mockResolvedValue(RATE);
  updateTaxRate.mockResolvedValue(RATE);
  deleteTaxRate.mockResolvedValue(true);
  listTaxClasses.mockResolvedValue([CLASS]);
  createTaxClass.mockResolvedValue(CLASS);
  updateTaxClass.mockResolvedValue(CLASS);
  deleteTaxClass.mockResolvedValue(true);
});

describe('tax jurisdictions', () => {
  it('lists, creates, renames and deletes', async () => {
    expect((await request(app).get('/api/admin/tax/jurisdictions').set(auth())).body.data).toEqual([JUR]);
    const created = await request(app).post('/api/admin/tax/jurisdictions').set(auth()).send({ name: ' State ' });
    expect(created.status).toBe(201);
    expect(createTaxJurisdiction).toHaveBeenCalledWith('State');
    expect((await request(app).put('/api/admin/tax/jurisdictions/j1').set(auth()).send({ name: 'X' })).status).toBe(200);
    expect((await request(app).delete('/api/admin/tax/jurisdictions/j1').set(auth())).status).toBe(200);
  });

  it('rejects an empty name and 404s unknown ids', async () => {
    expect((await request(app).post('/api/admin/tax/jurisdictions').set(auth()).send({ name: ' ' })).status).toBe(400);
    updateTaxJurisdiction.mockResolvedValue(null);
    deleteTaxJurisdiction.mockResolvedValue(false);
    expect((await request(app).put('/api/admin/tax/jurisdictions/x').set(auth()).send({ name: 'X' })).status).toBe(404);
    expect((await request(app).delete('/api/admin/tax/jurisdictions/x').set(auth())).status).toBe(404);
  });
});

describe('tax rates', () => {
  it('lists and creates with the active default applied', async () => {
    expect((await request(app).get('/api/admin/tax/rates').set(auth())).body.data).toEqual([RATE]);
    const res = await request(app)
      .post('/api/admin/tax/rates')
      .set(auth())
      .send({ jurisdictionId: 'j1', name: 'Sales', rateBps: 825 });
    expect(res.status).toBe(201);
    expect(createTaxRate).toHaveBeenCalledWith({ jurisdictionId: 'j1', name: 'Sales', rateBps: 825, active: true });
    expect(createAuditLog.mock.calls[0][0]).toMatchObject({ entity: 'tax_rate', action: 'create' });
  });

  it.each([-1, 10001, 8.25, '825'])('rejects rateBps %s', async (rateBps) => {
    const res = await request(app).post('/api/admin/tax/rates').set(auth()).send({ jurisdictionId: 'j1', name: 'S', rateBps });
    expect(res.status).toBe(400);
    expect(createTaxRate).not.toHaveBeenCalled();
  });

  it('patches without resetting omitted fields', async () => {
    await request(app).put('/api/admin/tax/rates/r1').set(auth()).send({ active: false });
    expect(updateTaxRate).toHaveBeenCalledWith('r1', { active: false });
  });

  it('404s unknown ids on update and delete', async () => {
    updateTaxRate.mockResolvedValue(null);
    deleteTaxRate.mockResolvedValue(false);
    expect((await request(app).put('/api/admin/tax/rates/x').set(auth()).send({ name: 'N' })).status).toBe(404);
    expect((await request(app).delete('/api/admin/tax/rates/x').set(auth())).status).toBe(404);
  });

  it('deletes', async () => {
    expect((await request(app).delete('/api/admin/tax/rates/r1').set(auth())).status).toBe(200);
  });
});

describe('tax classes', () => {
  it('lists and creates, audited as tax_class', async () => {
    expect((await request(app).get('/api/admin/tax/classes').set(auth())).body.data).toEqual([CLASS]);
    const res = await request(app).post('/api/admin/tax/classes').set(auth()).send({ name: 'Standard', kind: 'rates', rateIds: ['r1'] });
    expect(res.status).toBe(201);
    expect(createAuditLog.mock.calls[0][0]).toMatchObject({ entity: 'tax_class', action: 'create' });
  });

  it('defaults rateIds to empty and rejects an unknown kind', async () => {
    await request(app).post('/api/admin/tax/classes').set(auth()).send({ name: 'Exempt', kind: 'exempt' });
    expect(createTaxClass).toHaveBeenCalledWith({ name: 'Exempt', kind: 'exempt', rateIds: [] });
    expect((await request(app).post('/api/admin/tax/classes').set(auth()).send({ name: 'x', kind: 'bogus' })).status).toBe(400);
  });

  it('updates, deletes and 404s', async () => {
    expect((await request(app).put('/api/admin/tax/classes/c1').set(auth()).send({ rateIds: [] })).status).toBe(200);
    expect(updateTaxClass).toHaveBeenCalledWith('c1', { rateIds: [] });
    expect((await request(app).delete('/api/admin/tax/classes/c1').set(auth())).status).toBe(200);
    updateTaxClass.mockResolvedValue(null);
    deleteTaxClass.mockResolvedValue(false);
    expect((await request(app).put('/api/admin/tax/classes/x').set(auth()).send({ name: 'N' })).status).toBe(404);
    expect((await request(app).delete('/api/admin/tax/classes/x').set(auth())).status).toBe(404);
  });
});

describe('permissions', () => {
  it('lets a read-only user list but not write', async () => {
    userWith({ settings: { read: true, write: false } });
    expect((await request(app).get('/api/admin/tax/rates').set(auth())).status).toBe(200);
    expect((await request(app).post('/api/admin/tax/rates').set(auth()).send({ jurisdictionId: 'j', name: 'n', rateBps: 1 })).status).toBe(403);
    expect(createTaxRate).not.toHaveBeenCalled();
  });

  it('requires a token', async () => {
    expect((await request(app).get('/api/admin/tax/rates')).status).toBe(401);
  });
});

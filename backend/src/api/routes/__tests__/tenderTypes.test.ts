import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

/** The payment types routes with the adapter mocked: permissions, validation, the in-use delete rule and the audit trail. */
const getUserByEmail = vi.fn();
const listTenderTypes = vi.fn();
const getTenderType = vi.fn();
const createTenderType = vi.fn();
const updateTenderType = vi.fn();
const deleteTenderType = vi.fn();
const createAuditLog = vi.fn();

vi.mock('../../../services/database', () => ({
  default: {
    getAdapter: () => ({ getUserByEmail, listTenderTypes, getTenderType, createTenderType, updateTenderType, deleteTenderType, createAuditLog }),
  },
}));

const { default: config } = await import('../../../config');
const { default: app } = await import('../../../app');
const { ConflictError } = await import('../../../utils/errors');

const ID = '11111111-1111-4111-8111-111111111111';
const VENMO = { id: ID, name: 'Venmo', enabled: true, sortOrder: 1, referenceMode: 'optional', referenceLabel: 'Handle' };
const OFF = { ...VENMO, id: '22222222-2222-4222-8222-222222222222', name: 'Old', enabled: false };
const auth = () => ({ Authorization: `Bearer ${jwt.sign({ id: 'u1', email: 'a@example.com', roleIds: ['r1'] }, config.jwt.secret, { expiresIn: '1h' })}` });
const actor = (permissions: Record<string, unknown>) => ({
  id: 'u1', email: 'a@example.com', status: 'active', orgId: '00000000-0000-0000-0000-000000000001', roleIds: ['r1'],
  roles: [{ id: 'r1', name: 'Desk', systemRole: 'standard', permissions }],
});
const base = '/api/tender-types';

beforeEach(() => {
  vi.clearAllMocks();
  getUserByEmail.mockResolvedValue(actor({ orders: { read: true }, settings: { read: true, write: true } }));
  listTenderTypes.mockResolvedValue([VENMO, OFF]);
  getTenderType.mockResolvedValue(VENMO);
  createTenderType.mockResolvedValue(VENMO);
  updateTenderType.mockResolvedValue({ ...VENMO, name: 'Venmo Biz' });
  deleteTenderType.mockResolvedValue('deleted');
  createAuditLog.mockResolvedValue({});
});

describe('tender type routes', () => {
  it('lists every type, disabled ones included, with settings.read', async () => {
    expect((await request(app).get(base).set(auth())).body.data).toEqual([VENMO, OFF]);
    getUserByEmail.mockResolvedValue(actor({ orders: { read: true } }));
    expect((await request(app).get(base).set(auth())).status).toBe(403);
  });

  it('trims a cashier note, stores an empty one as null, and refuses one over 80 characters', async () => {
    createTenderType.mockImplementation(async (input) => ({ id: 't1', sortOrder: 0, ...input }));
    const send = (cashierNote: unknown) => request(app).post(base).set(auth()).send({ name: 'Zelle', cashierNote });
    expect((await send('  Send to 555-0100 ')).status).toBe(201);
    expect(createTenderType).toHaveBeenLastCalledWith(expect.objectContaining({ cashierNote: 'Send to 555-0100' }));
    expect((await send('   ')).status).toBe(201);
    expect(createTenderType).toHaveBeenLastCalledWith(expect.objectContaining({ cashierNote: null }));
    expect((await send('x'.repeat(80))).status).toBe(201);
    expect((await send('x'.repeat(81))).status).toBe(400);
  });

  it('creates a type, trimming and defaulting, and audits it', async () => {
    const response = await request(app).post(base).set(auth()).send({ name: '  Venmo ', referenceMode: 'optional', referenceLabel: '  ' });

    expect(response.status).toBe(201);
    expect(createTenderType).toHaveBeenCalledWith({ name: 'Venmo', enabled: true, referenceMode: 'optional', referenceLabel: null, cashierNote: null });
    expect(createAuditLog).toHaveBeenCalled();
  });

  it('rejects a blank name, an unknown reference mode and an over-long name', async () => {
    expect((await request(app).post(base).set(auth()).send({ name: '  ' })).status).toBe(400);
    expect((await request(app).post(base).set(auth()).send({ name: 'x', referenceMode: 'always' })).status).toBe(400);
    expect((await request(app).post(base).set(auth()).send({ name: 'x'.repeat(41) })).status).toBe(400);
    expect(createTenderType).not.toHaveBeenCalled();
  });

  it('refuses a built-in method\'s name on create and rename, in any case or spacing', async () => {
    for (const name of ['Card', ' cash ', 'GIFT_CARD', 'Store  Credit']) {
      expect((await request(app).post(base).set(auth()).send({ name })).status).toBe(400);
    }
    expect((await request(app).patch(`${base}/${'0'.repeat(8)}-0000-4000-8000-000000000068`).set(auth()).send({ name: 'Card' })).status).toBe(400);
    expect(createTenderType).not.toHaveBeenCalled();
  });

  it('answers 409 when the name is taken', async () => {
    createTenderType.mockRejectedValue(new ConflictError('A payment type with that name already exists'));
    expect((await request(app).post(base).set(auth()).send({ name: 'venmo' })).status).toBe(409);
  });

  it('writes only with settings.write', async () => {
    getUserByEmail.mockResolvedValue(actor({ orders: { read: true }, settings: { read: true, write: false } }));
    expect((await request(app).post(base).set(auth()).send({ name: 'x' })).status).toBe(403);
    expect((await request(app).patch(`${base}/${ID}`).set(auth()).send({ name: 'x' })).status).toBe(403);
    expect((await request(app).delete(`${base}/${ID}`).set(auth())).status).toBe(403);
  });

  it('renames, reorders and disables with only the fields sent', async () => {
    const response = await request(app).patch(`${base}/${ID}`).set(auth()).send({ name: ' Venmo Biz ', sortOrder: 0, enabled: false });

    expect(response.status).toBe(200);
    expect(updateTenderType).toHaveBeenCalledWith(ID, { name: 'Venmo Biz', sortOrder: 0, enabled: false });
    expect(createAuditLog).toHaveBeenCalled();
  });

  it('clears the reference label with null and 404s on an unknown type or a bad id', async () => {
    await request(app).patch(`${base}/${ID}`).set(auth()).send({ referenceLabel: null });
    expect(updateTenderType).toHaveBeenCalledWith(ID, { referenceLabel: null });

    getTenderType.mockResolvedValue(null);
    expect((await request(app).patch(`${base}/${ID}`).set(auth()).send({ name: 'x' })).status).toBe(404);
    expect((await request(app).patch(`${base}/nope`).set(auth()).send({ name: 'x' })).status).toBe(400);
    getTenderType.mockResolvedValue(VENMO);
    updateTenderType.mockResolvedValue(null);
    expect((await request(app).patch(`${base}/${ID}`).set(auth()).send({ name: 'x' })).status).toBe(404);
  });

  it('deletes an unused type, refuses one a sale used, and 404s on an unknown one', async () => {
    expect((await request(app).delete(`${base}/${ID}`).set(auth())).status).toBe(200);
    expect(createAuditLog).toHaveBeenCalled();

    deleteTenderType.mockResolvedValue('in_use');
    const used = await request(app).delete(`${base}/${ID}`).set(auth());
    expect(used.status).toBe(409);
    expect(used.body.error).toContain('can only be disabled');

    deleteTenderType.mockResolvedValue('missing');
    expect((await request(app).delete(`${base}/${ID}`).set(auth())).status).toBe(404);
  });
});

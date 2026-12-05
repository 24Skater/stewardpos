import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

const getUserByEmail = vi.fn();
const getRegisters = vi.fn();
const getRegisterById = vi.fn();
const listQuickKeys = vi.fn();
const replaceQuickKeys = vi.fn();
const createAuditLog = vi.fn();

vi.mock('../../../services/database', () => ({
  default: {
    getAdapter: () => ({
      getUserByEmail,
      getRegisters,
      getRegisterById,
      listQuickKeys,
      replaceQuickKeys,
      createAuditLog,
    }),
  },
}));

const { default: config } = await import('../../../config');
const { DEFAULT_ORG_ID } = await import('../../middleware/auth');
const { default: app } = await import('../../../app');

const REGISTER = { id: 'reg-1', orgId: DEFAULT_ORG_ID, displayCode: 'MAIN-01', registerNumber: 1, status: 'active' };
const key = (productId: string, position: number, registerId: string | null = null) => ({
  id: `k-${productId}`,
  registerId,
  productId,
  position,
});

const auth = () => ({
  Authorization: `Bearer ${jwt.sign({ id: 'u1', email: 'a@example.com', roleIds: ['r1'] }, config.jwt.secret, { expiresIn: '1h' })}`,
});
const actor = (permissions: Record<string, unknown>) => ({
  id: 'u1',
  email: 'a@example.com',
  status: 'active',
  orgId: '00000000-0000-0000-0000-000000000001',
  roleIds: ['r1'],
  roles: [{ id: 'r1', name: 'Staff', systemRole: 'standard', permissions }],
});

beforeEach(() => {
  vi.clearAllMocks();
  getUserByEmail.mockResolvedValue(actor({ inventory: { read: true, write: true } }));
  getRegisters.mockResolvedValue([REGISTER]);
  getRegisterById.mockResolvedValue(REGISTER);
  listQuickKeys.mockResolvedValue([]);
  replaceQuickKeys.mockImplementation(async (registerId: string | null, ids: string[]) =>
    ids.map((id, i) => key(id, i, registerId))
  );
  createAuditLog.mockResolvedValue({});
});

describe('PUT /api/quick-keys', () => {
  it('saves the store-wide grid in the order sent and audits it', async () => {
    const res = await request(app).put('/api/quick-keys').set(auth()).send({ productIds: ['b', 'a', 'c'] });

    expect(res.status).toBe(200);
    expect(replaceQuickKeys).toHaveBeenCalledWith(null, ['b', 'a', 'c']);
    expect(res.body.data.map((k: { productId: string }) => k.productId)).toEqual(['b', 'a', 'c']);
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ entity: 'quick_keys', after: ['b', 'a', 'c'] })
    );
  });

  it('saves a register grid, and 404s a register from another org', async () => {
    expect((await request(app).put('/api/quick-keys').set(auth()).send({ registerId: 'reg-1', productIds: ['a'] })).status).toBe(200);
    expect(replaceQuickKeys).toHaveBeenCalledWith('reg-1', ['a']);

    getRegisterById.mockResolvedValue({ ...REGISTER, orgId: 'other' });
    expect((await request(app).put('/api/quick-keys').set(auth()).send({ registerId: 'reg-1', productIds: [] })).status).toBe(404);
  });

  it('rejects a duplicate product and an oversized grid', async () => {
    expect((await request(app).put('/api/quick-keys').set(auth()).send({ productIds: ['a', 'a'] })).status).toBe(400);
    const many = Array.from({ length: 61 }, (_, i) => `p${i}`);
    expect((await request(app).put('/api/quick-keys').set(auth()).send({ productIds: many })).status).toBe(400);
    expect(replaceQuickKeys).not.toHaveBeenCalled();
  });

  it('needs inventory write', async () => {
    getUserByEmail.mockResolvedValue(actor({ inventory: { read: true } }));
    expect((await request(app).put('/api/quick-keys').set(auth()).send({ productIds: [] })).status).toBe(403);
  });
});

describe('GET /api/quick-keys', () => {
  it('lists exactly one grid', async () => {
    listQuickKeys.mockResolvedValue([key('a', 0)]);
    expect((await request(app).get('/api/quick-keys').set(auth())).body.data).toEqual([key('a', 0)]);
    expect(listQuickKeys).toHaveBeenLastCalledWith(null);

    await request(app).get('/api/quick-keys?registerId=reg-1').set(auth());
    expect(listQuickKeys).toHaveBeenLastCalledWith('reg-1');
  });
});

describe('GET /api/quick-keys/effective', () => {
  it('prefers the calling register own grid', async () => {
    listQuickKeys.mockImplementation(async (id: string | null) => [key(id ? 'mine' : 'shared', 0, id)]);

    const res = await request(app).get('/api/quick-keys/effective').set(auth());

    expect(res.body.data.map((k: { productId: string }) => k.productId)).toEqual(['mine']);
  });

  it('falls back to the store-wide grid when the register has none', async () => {
    listQuickKeys.mockImplementation(async (id: string | null) => (id ? [] : [key('shared', 0)]));

    const res = await request(app).get('/api/quick-keys/effective').set(auth());

    expect(res.body.data.map((k: { productId: string }) => k.productId)).toEqual(['shared']);
  });
});

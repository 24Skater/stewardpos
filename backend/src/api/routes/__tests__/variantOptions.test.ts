import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

const getUserByEmail = vi.fn();
const createVariant = vi.fn();
const updateVariant = vi.fn();
const createAuditLog = vi.fn();

vi.mock('../../../services/database', () => ({
  default: { getAdapter: () => ({ getUserByEmail, createVariant, updateVariant, createAuditLog }) },
}));

const { default: config } = await import('../../../config');
const { default: app } = await import('../../../app');

const token = () =>
  jwt.sign({ id: 'u1', email: 'admin@example.com', roleIds: ['r1'] }, config.jwt.secret, { expiresIn: '1h' });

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
  createAuditLog.mockResolvedValue({});
  createVariant.mockImplementation(async (_p: string, data: Record<string, unknown>) => ({ id: 'v1', ...data }));
  updateVariant.mockImplementation(async (_p: string, _v: string, data: Record<string, unknown>) => ({ id: 'v1', ...data }));
});

describe('variant options on the API', () => {
  it('accepts generic options on create and passes them to the adapter', async () => {
    const res = await request(app)
      .post('/api/products/p1/variants')
      .set('Authorization', `Bearer ${token()}`)
      .send({ sku: 'GUM', options: [{ type: 'Flavor', value: 'Mint' }] });

    expect(res.status).toBe(201);
    expect(createVariant).toHaveBeenCalledWith('p1', expect.objectContaining({ options: [{ type: 'Flavor', value: 'Mint' }] }));
  });

  it('still accepts size and color without options', async () => {
    const res = await request(app)
      .post('/api/products/p1/variants')
      .set('Authorization', `Bearer ${token()}`)
      .send({ size: 'M', color: 'Red' });

    expect(res.status).toBe(201);
    expect(createVariant.mock.calls[0][1]).toMatchObject({ size: 'M', color: 'Red' });
  });

  it('accepts options on update', async () => {
    const res = await request(app)
      .put('/api/products/p1/variants/v1')
      .set('Authorization', `Bearer ${token()}`)
      .send({ options: [{ type: 'Flavor', value: 'Mango' }] });

    expect(res.status).toBe(200);
    expect(updateVariant.mock.calls[0][2]).toEqual({ options: [{ type: 'Flavor', value: 'Mango' }] });
  });

  it('rejects duplicate option types and blank values', async () => {
    const dup = await request(app)
      .post('/api/products/p1/variants')
      .set('Authorization', `Bearer ${token()}`)
      .send({ options: [{ type: 'Flavor', value: 'Mint' }, { type: 'flavor', value: 'Mango' }] });
    const blank = await request(app)
      .post('/api/products/p1/variants')
      .set('Authorization', `Bearer ${token()}`)
      .send({ options: [{ type: 'Flavor', value: '  ' }] });

    expect(dup.status).toBe(400);
    expect(blank.status).toBe(400);
    expect(createVariant).not.toHaveBeenCalled();
  });
});

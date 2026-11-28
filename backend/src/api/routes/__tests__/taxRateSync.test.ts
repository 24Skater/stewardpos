import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

/** Until the tax screen ships, saving the single rate in settings must reach the engine. */
const getUserByEmail = vi.fn();
const getSettings = vi.fn();
const updateSettings = vi.fn();
const createAuditLog = vi.fn();
const listTaxClasses = vi.fn();
const updateTaxRate = vi.fn();

vi.mock('../../../services/database', () => ({
  default: {
    getAdapter: () => ({ getUserByEmail, getSettings, updateSettings, createAuditLog, listTaxClasses, updateTaxRate }),
  },
}));

const { default: config } = await import('../../../config');
const { default: app } = await import('../../../app');

const auth = () => ({
  Authorization: `Bearer ${jwt.sign({ id: 'u1', email: 'admin@example.com', roleIds: ['r1'] }, config.jwt.secret, { expiresIn: '1h' })}`,
});
const put = (body: Record<string, unknown>) => request(app).put('/api/admin/settings').set(auth()).send(body);

beforeEach(() => {
  vi.clearAllMocks();
  getUserByEmail.mockResolvedValue({
    id: 'u1',
    email: 'admin@example.com',
    status: 'active',
    roleIds: ['r1'],
    roles: [{ id: 'r1', name: 'Owner', systemRole: 'standard', permissions: { settings: { read: true, write: true } } }],
  });
  getSettings.mockResolvedValue({ taxRateDefault: 0.08 });
  updateSettings.mockImplementation(async (patch: Record<string, unknown>) => ({ ...patch }));
  createAuditLog.mockResolvedValue({ id: 'a1' });
  updateTaxRate.mockResolvedValue({});
});

describe('PUT /api/admin/settings taxRateDefault', () => {
  it('updates the single rate of the Standard class', async () => {
    listTaxClasses.mockResolvedValue([{ id: 'c1', name: 'Standard', kind: 'rates', rateIds: ['r1'] }]);
    expect((await put({ taxRateDefault: 0.0825 })).status).toBe(200);
    expect(updateTaxRate).toHaveBeenCalledWith('r1', { rateBps: 825 });
  });

  it('does nothing when there is no Standard class', async () => {
    listTaxClasses.mockResolvedValue([{ id: 'c2', name: 'Food', kind: 'exempt', rateIds: [] }]);
    expect((await put({ taxRateDefault: 0.1 })).status).toBe(200);
    expect(updateTaxRate).not.toHaveBeenCalled();
  });

  it('leaves a Standard class with zero or several rates alone', async () => {
    for (const rateIds of [[], ['r1', 'r2']]) {
      listTaxClasses.mockResolvedValue([{ id: 'c1', name: 'Standard', kind: 'rates', rateIds }]);
      await put({ taxRateDefault: 0.1 });
    }
    expect(updateTaxRate).not.toHaveBeenCalled();
  });

  it('does not look at tax classes when the rate is not in the update', async () => {
    await put({ storeName: 'X' });
    expect(listTaxClasses).not.toHaveBeenCalled();
  });
});

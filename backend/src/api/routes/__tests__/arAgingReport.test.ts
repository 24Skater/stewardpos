import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

/** `GET /api/reports/ar-aging`: behind reports:read, validated date, dollars on the wire. */
const getUserByEmail = vi.fn();
const getArAging = vi.fn();
const getSettings = vi.fn();

vi.mock('../../../services/database', () => ({
  default: { getAdapter: () => ({ getUserByEmail, getArAging, getSettings }) },
}));

const { default: config } = await import('../../../config');
const { default: app } = await import('../../../app');

const auth = (permissions: Record<string, unknown>) => {
  getUserByEmail.mockResolvedValue({
    id: 'u1', email: 'm@example.com', status: 'active', orgId: '00000000-0000-0000-0000-000000000001', roleIds: ['r1'],
    roles: [{ id: 'r1', name: 'Mgr', systemRole: 'standard', permissions }],
  });
  return { Authorization: `Bearer ${jwt.sign({ id: 'u1', email: 'm@example.com', roleIds: ['r1'] }, config.jwt.secret, { expiresIn: '1h' })}` };
};

const BUCKETS = { current: 1_000, days1to30: 0, days31to60: 250, days61to90: 0, days90plus: 5 };

beforeEach(() => {
  vi.resetAllMocks();
  getSettings.mockResolvedValue({ timezone: 'UTC' });
  getArAging.mockResolvedValue({
    asOf: '2026-06-30',
    buckets: BUCKETS,
    totalCents: 1_255,
    customers: [{ customerId: 'c1', customerName: 'Ada', buckets: BUCKETS, totalCents: 1_255 }],
  });
});

describe('GET /api/reports/ar-aging', () => {
  it('returns dollars for the date asked', async () => {
    const res = await request(app).get('/api/reports/ar-aging?asOf=2026-06-30').set(auth({ reports: { read: true } }));
    expect(res.status).toBe(200);
    expect(getArAging).toHaveBeenCalledWith('2026-06-30');
    expect(res.body.data).toEqual({
      asOf: '2026-06-30',
      buckets: { current: 10, days1to30: 0, days31to60: 2.5, days61to90: 0, days90plus: 0.05 },
      total: 12.55,
      customers: [
        { customerId: 'c1', customerName: 'Ada', buckets: { current: 10, days1to30: 0, days31to60: 2.5, days61to90: 0, days90plus: 0.05 }, total: 12.55 },
      ],
    });
  });

  it("defaults to today in the store's timezone", async () => {
    await request(app).get('/api/reports/ar-aging').set(auth({ reports: { read: true } }));
    expect(getArAging).toHaveBeenCalledWith(expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/));
  });

  it.each(['2026-13-45', 'yesterday', '2026-6-1'])('rejects %s', async (asOf) => {
    const res = await request(app).get(`/api/reports/ar-aging?asOf=${asOf}`).set(auth({ reports: { read: true } }));
    expect(res.status).toBe(400);
    expect(getArAging).not.toHaveBeenCalled();
  });

  it('needs reports read', async () => {
    expect((await request(app).get('/api/reports/ar-aging').set(auth({ services: { read: true } }))).status).toBe(403);
  });
});

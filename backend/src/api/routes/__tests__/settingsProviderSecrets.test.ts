import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

const getUserByEmail = vi.fn();
const getSettings = vi.fn();
const updateSettings = vi.fn();

vi.mock('../../../services/database', () => ({
  default: { getAdapter: () => ({ getUserByEmail, getSettings, updateSettings, listTenderTypes: async () => [] }) },
}));

const { default: config } = await import('../../../config');
const { default: app } = await import('../../../app');

const token = () => jwt.sign({ id: 'u1', email: 'admin@example.com', roleIds: ['r1'] }, config.jwt.secret, { expiresIn: '1h' });

const stored = {
  taxRateDefault: 0.08,
  storeName: 'Test Store',
  providers: {
    email: { provider: 'sendgrid', credentials: { apiKey: 'enc:v1:stored-key', from: 'shop@example.com' } },
    sms: { provider: 'twilio', credentials: { accountSid: 'AC1', authToken: 'enc:v1:stored-token' } },
  },
};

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
  getSettings.mockResolvedValue(stored);
  updateSettings.mockImplementation(async (patch: Record<string, unknown>) => ({ ...stored, ...patch }));
});

describe('email and SMS provider secrets', () => {
  it('GET never returns them, only a configured flag', async () => {
    const res = await request(app).get('/api/admin/settings').set('Authorization', `Bearer ${token()}`);
    expect(JSON.stringify(res.body)).not.toContain('stored-key');
    expect(JSON.stringify(res.body)).not.toContain('stored-token');
    expect(res.body.data.providers.email.credentials).toEqual({ from: 'shop@example.com', apiKeyConfigured: true });
    expect(res.body.data.providers.sms.credentials).toEqual({ accountSid: 'AC1', authTokenConfigured: true });
  });

  it('PUT keeps the stored secret when the field comes back blank', async () => {
    const res = await request(app)
      .put('/api/admin/settings')
      .set('Authorization', `Bearer ${token()}`)
      .send({ providers: { email: { provider: 'sendgrid', credentials: { from: 'new@example.com', apiKeyConfigured: true } } } });
    expect(res.status).toBe(200);
    const saved = updateSettings.mock.calls[0][0].providers.email.credentials;
    expect(saved.apiKey).toBe('enc:v1:stored-key');
    expect(saved).not.toHaveProperty('apiKeyConfigured');
    expect(JSON.stringify(res.body)).not.toContain('stored-key');
  });
});

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

const getUserByEmail = vi.fn();
const seed = vi.fn();
const close = vi.fn();
const sqliteExec = vi.fn();

vi.mock('../../../services/database', () => ({
  default: { getAdapter: () => ({ getUserByEmail, getDisplayState: async () => null, db: { exec: sqliteExec } }) },
}));

// The TRUNCATEs run as the database owner; their order is asserted in ownerDb.test.ts.
const resetDemoData = vi.fn();
vi.mock('../../../services/ownerDb', () => ({ resetDemoData: () => resetDemoData() }));

const ONE_ORG = ['00000000-0000-0000-0000-000000000001'];
const listOrgIds = vi.fn();
vi.mock('../../../services/systemDb', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/systemDb')>()),
  listOrgIds: () => listOrgIds(),
}));

vi.mock('../../../services/seeder', () => ({
  Seeder: class {
    seed = seed;
    close = close;
  },
}));

const { default: config } = await import('../../../config');
const { default: app } = await import('../../../app');
const { subscribe, resetDisplayHub } = await import('../../../services/displayHub');

const originalEnv = config.nodeEnv;

function token(): string {
  return jwt.sign({ id: 'u1', email: 'admin@example.com', roleIds: ['r1'] }, config.jwt.secret, {
    expiresIn: '1h',
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  seed.mockResolvedValue(undefined);
  close.mockResolvedValue(undefined);
  listOrgIds.mockResolvedValue(ONE_ORG);
  getUserByEmail.mockResolvedValue({
    id: 'u1',
    email: 'admin@example.com',
    status: 'active',
    orgId: '00000000-0000-0000-0000-000000000001',
    roleIds: ['r1'],
    roles: [{ id: 'r1', name: 'Admin', systemRole: 'admin', permissions: {} }],
  });
});

afterEach(() => {
  (config as { nodeEnv: string }).nodeEnv = originalEnv;
});

describe('POST /api/admin/reset-database', () => {
  it('refuses outright in production', async () => {
    // It truncates the sales ledger, deletes every staff account, and reseeds an
    // admin whose password is published in this repository. One click on a live
    // install would be unrecoverable.
    (config as { nodeEnv: string }).nodeEnv = 'production';

    const response = await request(app)
      .post('/api/admin/reset-database')
      .set('Authorization', `Bearer ${token()}`)
      .send({ confirm: 'RESET' });

    expect(response.status).toBe(403);
    expect(seed).not.toHaveBeenCalled();
  });

  it('requires an explicit confirmation outside production', async () => {
    (config as { nodeEnv: string }).nodeEnv = 'development';

    const response = await request(app)
      .post('/api/admin/reset-database')
      .set('Authorization', `Bearer ${token()}`)
      .send({});

    expect(response.status).toBe(400);
    expect(seed).not.toHaveBeenCalled();
  });

  it('rejects a confirmation that is merely truthy', async () => {
    (config as { nodeEnv: string }).nodeEnv = 'development';

    const response = await request(app)
      .post('/api/admin/reset-database')
      .set('Authorization', `Bearer ${token()}`)
      .send({ confirm: true });

    expect(response.status).toBe(400);
    expect(seed).not.toHaveBeenCalled();
  });

  it('proceeds in development with the confirmation', async () => {
    (config as { nodeEnv: string }).nodeEnv = 'development';
    // Own configuration, not whatever the environment happens to hold.
    const original = { ...config.database };
    config.database.adapter = 'postgres';
    config.database.ownerUser = 'shop_owner';
    try {
      const response = await request(app)
        .post('/api/admin/reset-database')
        .set('Authorization', `Bearer ${token()}`)
        .send({ confirm: 'RESET' });

      expect(response.status).toBe(200);
      expect(seed).toHaveBeenCalled();
    } finally {
      Object.assign(config.database, original);
    }
  });

  it('resets through the owner-role service on Postgres, before reseeding', async () => {
    (config as { nodeEnv: string }).nodeEnv = 'development';
    const original = { ...config.database };
    config.database.adapter = 'postgres';
    config.database.ownerUser = 'shop_owner';
    try {
      const response = await request(app)
        .post('/api/admin/reset-database')
        .set('Authorization', `Bearer ${token()}`)
        .send({ confirm: 'RESET' });

      expect(response.status).toBe(200);
      expect(resetDemoData).toHaveBeenCalledTimes(1);
      expect(resetDemoData.mock.invocationCallOrder[0]).toBeLessThan(seed.mock.invocationCallOrder[0]);
    } finally {
      Object.assign(config.database, original);
    }
  });

  it('refuses with 409, touching nothing, when the database holds more than one organization', async () => {
    (config as { nodeEnv: string }).nodeEnv = 'development';
    const original = { ...config.database };
    config.database.adapter = 'postgres';
    config.database.ownerUser = 'shop_owner';
    listOrgIds.mockResolvedValue([...ONE_ORG, '22222222-2222-4222-8222-222222222222']);
    try {
      const response = await request(app)
        .post('/api/admin/reset-database')
        .set('Authorization', `Bearer ${token()}`)
        .send({ confirm: 'RESET' });

      expect(response.status).toBe(409);
      expect(response.body.error).toMatch(/more than one organization/);
      expect(resetDemoData).not.toHaveBeenCalled();
      expect(seed).not.toHaveBeenCalled();
    } finally {
      Object.assign(config.database, original);
    }
  });

  it('refuses with a clear message when the server has no owner credentials', async () => {
    (config as { nodeEnv: string }).nodeEnv = 'development';
    const original = { ...config.database };
    config.database.adapter = 'postgres';
    config.database.ownerUser = undefined;
    try {
      const response = await request(app)
        .post('/api/admin/reset-database')
        .set('Authorization', `Bearer ${token()}`)
        .send({ confirm: 'RESET' });

      expect(response.status).toBe(403);
      expect(response.body.error).toMatch(/DEMO_KEEP_OWNER_CREDENTIALS/);
      expect(resetDemoData).not.toHaveBeenCalled();
    } finally {
      Object.assign(config.database, original);
    }
  });

  it('removes paired displays and their stored sales on SQLite, and closes open display streams', async () => {
    (config as { nodeEnv: string }).nodeEnv = 'development';
    const original = config.database.adapter;
    config.database.adapter = 'sqlite';
    const close = vi.fn();
    await subscribe('r1', { displayId: 'd1', isTouch: false, push: vi.fn(), close });
    try {
      const response = await request(app).post('/api/admin/reset-database').set('Authorization', `Bearer ${token()}`).send({ confirm: 'RESET' });

      expect(response.status).toBe(200);
      const sql = String(sqliteExec.mock.calls[0][0]);
      expect(sql).toContain('DELETE FROM display_states;');
      expect(sql).toContain('DELETE FROM customer_displays;');
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      config.database.adapter = original;
      resetDisplayHub();
    }
  });

  it('still requires an admin', async () => {
    (config as { nodeEnv: string }).nodeEnv = 'development';
    getUserByEmail.mockResolvedValue({
      id: 'u1',
      email: 'admin@example.com',
      status: 'active',
      orgId: '00000000-0000-0000-0000-000000000001',
      roleIds: ['r1'],
      roles: [{ id: 'r1', name: 'Supervisor', systemRole: 'supervisor', permissions: {} }],
    });

    const response = await request(app)
      .post('/api/admin/reset-database')
      .set('Authorization', `Bearer ${token()}`)
      .send({ confirm: 'RESET' });

    expect(response.status).toBe(403);
    expect(seed).not.toHaveBeenCalled();
  });
});

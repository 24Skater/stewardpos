import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';

/**
 * `POST /api/setup/complete` — the provisioning flow itself.
 *
 * `setupRoutes.test.ts` proves the guard is mounted; the integration suite runs
 * the flow against a real Postgres. Neither covers what this file does: the
 * branches *inside* the flow, with the database mocked out, which is where the
 * decisions live that a green provisioning run would never reveal.
 *
 * This endpoint is unauthenticated by necessity — there is no account to sign
 * in with before setup — so every branch here is reachable by anyone who can
 * open a socket to a not-yet-provisioned instance. Two of the cases below are
 * the difference between a first-run wizard and a way to take over a store.
 */

const query = vi.fn();
const reset = vi.fn();
const runMigrations = vi.fn();
const migratorClose = vi.fn();
const seed = vi.fn();
const seederClose = vi.fn();

vi.mock('../../../services/database', () => ({
  default: {
    getAdapter: () => ({ getUserByEmail: async () => ({ id: 'u1' }) }),
    reset,
  },
}));
// The administrator is linked to a sign-in identity after creation (T-62b).
vi.mock('../../../services/systemDb', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/systemDb')>()),
  ensureIdentityForUser: async () => 'identity-1',
}));

vi.mock('../../../services/migrator', () => ({
  Migrator: class {
    runMigrations = runMigrations;
    close = migratorClose;
  },
}));

vi.mock('../../../services/seeder', () => ({
  Seeder: class {
    seed = seed;
    close = seederClose;
  },
}));

// Every pool the setup flow opens (system-role reads, the app-role admin insert) lands on `query`.
// `connect()` hands back a client on the same spy, so the BEGIN / advisory lock / COMMIT calls are visible.
const poolConfigs: Array<Record<string, unknown>> = [];
vi.mock('pg', () => ({
  Pool: class {
    constructor(cfg: Record<string, unknown>) {
      poolConfigs.push(cfg);
    }
    query = (sql: string, params?: unknown[]) => query(sql, params);
    connect = async () => ({ query: (sql: string, params?: unknown[]) => query(sql, params), release: () => undefined });
    end = () => Promise.resolve();
  },
}));
const { default: app } = await import('../../../app');
const { default: config } = await import('../../../config');
const { PERMISSION_RESOURCES } = await import('../../middleware/authorize');

const VALID = {
  adminUser: { name: 'Owner', email: 'owner@shop.test', password: 'CorrectHorse1!' },
  database: { adapter: 'postgres' as const },
  auth: { methods: ['local' as const] },
  environment: 'production' as const,
  demoMode: false,
};

// The migrator step runs only where the server holds owner credentials.
config.database.adapter = 'postgres';
config.database.systemUser = 'shop_system';
config.database.systemPassword = 'system-pw';
config.database.ownerUser = 'shop_owner';

/** `config` is a module singleton the route deliberately mutates. */
const originalDatabaseConfig = { ...config.database };

/**
 * Answer `getSetupState`'s two questions as an un-provisioned instance, then
 * whatever the test wants for the admin-creation step.
 */
function adapterAnswers({ existingAdminRole = false, emailTaken = false } = {}) {
  query.mockImplementation(async (sql: string) => {
    // getSetupState: schema present, but no admin yet — so the guard lets us by.
    if (sql.includes('information_schema.tables')) return { rows: [{ exists: true }] };
    if (sql.includes("r.system_role = 'admin'")) return { rows: [{ count: '0' }] };

    if (sql.includes("SELECT id FROM roles")) {
      return { rows: existingAdminRole ? [{ id: 'role-1' }] : [] };
    }
    if (sql.includes('INSERT INTO roles')) return { rows: [{ id: 'role-1' }] };
    if (sql.includes('INSERT INTO users')) {
      return { rows: emailTaken ? [] : [{ id: 'user-1' }] };
    }
    return { rows: [] };
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  adapterAnswers();
  poolConfigs.length = 0;
  runMigrations.mockResolvedValue(undefined);
  migratorClose.mockResolvedValue(undefined);
  seed.mockResolvedValue(undefined);
  seederClose.mockResolvedValue(undefined);
});

afterEach(() => {
  Object.assign(config.database, originalDatabaseConfig);
});

describe('validation', () => {
  it('refuses a password under eight characters', async () => {
    const response = await request(app)
      .post('/api/setup/complete')
      .send({ ...VALID, adminUser: { ...VALID.adminUser, password: 'short1!' } });

    expect(response.status).toBe(400);
  });

  it('refuses an address that is not an email', async () => {
    const response = await request(app)
      .post('/api/setup/complete')
      .send({ ...VALID, adminUser: { ...VALID.adminUser, email: 'not-an-email' } });

    expect(response.status).toBe(400);
  });

  it('refuses a setup with no authentication method at all', async () => {
    // An instance with no way to sign in is provisioned and unusable, and the
    // only route that could fix it refuses to run twice.
    const response = await request(app)
      .post('/api/setup/complete')
      .send({ ...VALID, auth: { methods: [] } });

    expect(response.status).toBe(400);
  });

  it('does not migrate anything when the body is invalid', async () => {
    await request(app).post('/api/setup/complete').send({ adminUser: {} });

    expect(runMigrations).not.toHaveBeenCalled();
  });
});

describe('step 1 — which database', () => {
  it.each([
    ['a host', { adapter: 'postgres', host: 'db.internal' }],
    ['credentials', { adapter: 'postgres', user: 'shop', password: 'sup3rsecret' }],
    ['owner credentials', { adapter: 'postgres', ownerUser: 'root', ownerPassword: 'pw' }],
  ])('refuses a body that carries %s, pointing at the DB_* variables', async (_label, database) => {
    const response = await request(app).post('/api/setup/complete').send({ ...VALID, database });

    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/DB_\* variables/);
    expect(JSON.stringify(response.body)).not.toContain('sup3rsecret');
    expect(runMigrations).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalledWith(expect.stringContaining('INSERT INTO users'), expect.anything());
  });

  it('never opens a connection from what the caller sent', async () => {
    await request(app)
      .post('/api/setup/complete')
      .send({ ...VALID, database: { adapter: 'postgres', host: 'attacker.test' } });

    expect(poolConfigs.map((c) => c.host)).not.toContain('attacker.test');
  });

  it('refuses an adapter that differs from the server’s own DB_ADAPTER', async () => {
    const response = await request(app)
      .post('/api/setup/complete')
      .send({ ...VALID, database: { adapter: 'sqlite' } });

    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/DB_ADAPTER/);
  });

  it('provisions the configured database from just the adapter name', async () => {
    const response = await request(app).post('/api/setup/complete').send(VALID);

    expect(response.status).toBe(200);
    expect(runMigrations).toHaveBeenCalled();
  });

  it('does not repoint the running process', async () => {
    const before = { ...config.database };

    await request(app).post('/api/setup/complete').send({ ...VALID, demoMode: true });

    expect(config.database).toEqual(before);
    expect(reset).not.toHaveBeenCalled();
  });
});

describe('step 2 — migrations', () => {
  it('skips migrating when the server holds no owner credentials, since the entrypoint already did', async () => {
    config.database.ownerUser = undefined;

    const response = await request(app).post('/api/setup/complete').send(VALID);

    expect(response.status).toBe(200);
    expect(runMigrations).not.toHaveBeenCalled();
  });

  it('reports a migration failure as a server error', async () => {
    runMigrations.mockRejectedValueOnce(new Error('relation already exists'));

    const response = await request(app).post('/api/setup/complete').send(VALID);

    expect(response.status).toBe(500);
    expect(response.body.error).toMatch(/migration failed/i);
  });

  it('closes the migrator even when the migration throws', async () => {
    // The migrator opens its own pool. Leaving it open held connections against
    // the freshly provisioned database for the life of the process.
    runMigrations.mockRejectedValueOnce(new Error('boom'));

    await request(app).post('/api/setup/complete').send(VALID);

    expect(migratorClose).toHaveBeenCalled();
  });
});
describe('step 3 — the founding administrator', () => {
  it('takes the setup lock and re-checks for an admin inside the transaction', async () => {
    await request(app).post('/api/setup/complete').send(VALID);

    const sql = query.mock.calls.map(([text]) => String(text));
    const begin = sql.indexOf('BEGIN');
    const lock = sql.findIndex((text) => text.includes('pg_advisory_xact_lock'));
    const insert = sql.findIndex((text) => text.includes('INSERT INTO users'));
    expect(begin).toBeGreaterThanOrEqual(0);
    expect(lock).toBeGreaterThan(begin);
    expect(insert).toBeGreaterThan(lock);
    expect(sql).toContain('COMMIT');
  });

  it('answers 409 and inserts nothing when another setup created the admin first', async () => {
    let counts = 0;
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('information_schema.tables')) return { rows: [{ exists: true }] };
      // The guard sees no admin; by the time the lock is held, one exists.
      if (sql.includes("r.system_role = 'admin'")) return { rows: [{ count: counts++ === 0 ? '0' : '1' }] };
      return { rows: [] };
    });

    const response = await request(app).post('/api/setup/complete').send(VALID);

    expect(response.status).toBe(409);
    const sql = query.mock.calls.map(([text]) => String(text));
    expect(sql.some((text) => text.includes('INSERT INTO users'))).toBe(false);
    expect(sql).toContain('ROLLBACK');
  });
  it('grants every permission resource, not a hand-written subset', async () => {
    // This list drifted once already: it named seven resources and omitted
    // orders, returns and discounts. Harmless only for as long as the
    // `system_role: 'admin'` bypass exists.
    await request(app).post('/api/setup/complete').send(VALID);

    const roleInsert = query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO roles'));
    expect(roleInsert, 'no admin role was created').toBeDefined();

    const permissions = JSON.parse(roleInsert![1][2]);

    expect(Object.keys(permissions).sort()).toEqual([...PERMISSION_RESOURCES].sort());
    for (const resource of PERMISSION_RESOURCES) {
      expect(permissions[resource]).toEqual({ read: true, write: true, delete: true });
    }
  });

  it('stores a hash, never the password itself', async () => {
    await request(app).post('/api/setup/complete').send(VALID);

    const userInsert = query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO users'));
    const params = userInsert![1] as string[];

    expect(params).not.toContain(VALID.adminUser.password);
    expect(params[1]).toMatch(/^\$2[aby]\$/);
  });

  it('refuses to take over an address that already has an account', async () => {
    // The endpoint needs no credentials. An upsert here would let anyone reset
    // any existing user's password by claiming their email address.
    adapterAnswers({ existingAdminRole: true, emailTaken: true });

    const response = await request(app).post('/api/setup/complete').send(VALID);

    expect(response.status).toBe(409);
    expect(response.body.error).toMatch(/already exists/i);
  });

  it('reuses the admin role when one is already there', async () => {
    adapterAnswers({ existingAdminRole: true });

    await request(app).post('/api/setup/complete').send(VALID);

    const roleInsert = query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO roles'));
    expect(roleInsert).toBeUndefined();
  });

  it('assigns the role to the account it just created', async () => {
    await request(app).post('/api/setup/complete').send(VALID);

    const assignment = query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO user_roles'));

    expect(assignment).toBeDefined();
    expect(assignment![1]).toEqual(['user-1', 'role-1']);
  });

  it('reports a failure to create the administrator as a server error', async () => {
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('information_schema.tables')) return { rows: [{ exists: true }] };
      if (sql.includes("r.system_role = 'admin'")) return { rows: [{ count: '0' }] };
      throw new Error('permission denied for table roles');
    });

    const response = await request(app).post('/api/setup/complete').send(VALID);

    expect(response.status).toBe(500);
    expect(response.body.error).toMatch(/failed to create admin user/i);
  });
});

describe('step 4 — demo data', () => {
  it('seeds when demo mode is asked for', async () => {
    await request(app).post('/api/setup/complete').send({ ...VALID, demoMode: true });

    expect(seed).toHaveBeenCalled();
    expect(seederClose).toHaveBeenCalled();
  });

  it('does not seed otherwise', async () => {
    await request(app).post('/api/setup/complete').send(VALID);

    expect(seed).not.toHaveBeenCalled();
  });

  it('still completes when seeding fails, since demo data is not the point', async () => {
    seed.mockRejectedValueOnce(new Error('duplicate key'));

    const response = await request(app)
      .post('/api/setup/complete')
      .send({ ...VALID, demoMode: true });

    expect(response.status).toBe(200);
  });
});

describe('the response', () => {
  it('confirms the account and environment it provisioned', async () => {
    const response = await request(app).post('/api/setup/complete').send(VALID);

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual({
      adminEmail: VALID.adminUser.email,
      environment: 'production',
    });
  });

  it('does not return the password or its hash', async () => {
    const response = await request(app).post('/api/setup/complete').send(VALID);

    const body = JSON.stringify(response.body);
    expect(body).not.toContain(VALID.adminUser.password);
    expect(body).not.toMatch(/\$2[aby]\$/);
  });
});

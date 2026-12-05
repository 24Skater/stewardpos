import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';

/**
 * The setup wizard on a SQLite install.
 *
 * The SQLite native binding does not build everywhere, so the adapter's `db`
 * handle is a fake that follows better-sqlite3's contract: `run()` returns
 * `{ changes, lastInsertRowid }`, and `lastInsertRowid` is SQLite's integer
 * rowid — not the table's `id`, which in every StewardPOS SQLite table is a
 * TEXT hex value (`migrations/sqlite/001_initial_schema.sql`).
 */
const sqlite = vi.hoisted(() => ({
  runs: [] as Array<{ sql: string; args: unknown[] }>,
  adminRole: undefined as { id: string } | undefined,
  usersTableExists: true,
  adminCount: 0,
  emailTaken: false,
  countThrows: false,
  /** Admin count answers: first the guard's read, then the re-check inside the transaction. */
  countSequence: undefined as number[] | undefined,
  execs: [] as string[],
}));

const fakeDb = {
  exec: (sql: string) => {
    sqlite.execs.push(sql);
  },
  prepare: (sql: string) => ({
    get: (...args: unknown[]) => {
      if (/RETURNING id/.test(sql)) {
        sqlite.runs.push({ sql, args });
        const conflict = /INSERT INTO users/.test(sql) && sqlite.emailTaken;
        return conflict ? undefined : { id: `hex-${sqlite.runs.length}` };
      }
      if (/sqlite_master/.test(sql)) return sqlite.usersTableExists ? { name: 'users' } : undefined;
      if (/COUNT\(\*\)/.test(sql)) {
        if (sqlite.countThrows) throw new Error('database is locked');
        return { count: sqlite.countSequence ? (sqlite.countSequence.shift() ?? 1) : sqlite.adminCount };
      }
      if (/SELECT id FROM roles/.test(sql)) return sqlite.adminRole;
      return undefined;
    },
    run: (...args: unknown[]) => {
      sqlite.runs.push({ sql, args });
      const conflict = /INSERT INTO users/.test(sql) && sqlite.emailTaken;
      return { changes: conflict ? 0 : 1, lastInsertRowid: sqlite.runs.length };
    },
  }),
};

const reset = vi.fn();
const runMigrations = vi.fn();

vi.mock('../../../services/database', () => ({
  default: { getAdapter: () => ({ db: fakeDb, getUserByEmail: async () => ({ id: 'u1' }) }), reset },
}));
// The administrator is linked to a sign-in identity after creation (T-62b).
vi.mock('../../../services/systemDb', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/systemDb')>()),
  ensureIdentityForUser: async () => 'identity-1',
}));
vi.mock('../../../services/migrator', () => ({
  Migrator: class {
    runMigrations = runMigrations;
    close = vi.fn();
  },
}));
vi.mock('../../../services/seeder', () => ({
  Seeder: class {
    seed = vi.fn();
    close = vi.fn();
  },
}));

const { default: app } = await import('../../../app');
const { default: config } = await import('../../../config');

const original = { ...config.database };

const SETUP = {
  adminUser: { name: 'Owner', email: 'owner@shop.test', password: 'CorrectHorse1!' },
  database: { adapter: 'sqlite' as const },
  auth: { methods: ['local' as const] },
  environment: 'production' as const,
  demoMode: false,
};

const inserts = (table: string) =>
  sqlite.runs.filter((r) => new RegExp(`INSERT (OR IGNORE )?INTO ${table}\\b`).test(r.sql));

beforeEach(() => {
  vi.clearAllMocks();
  sqlite.runs = [];
  sqlite.adminRole = undefined;
  sqlite.usersTableExists = true;
  sqlite.adminCount = 0;
  sqlite.emailTaken = false;
  sqlite.countThrows = false;
  sqlite.countSequence = undefined;
  sqlite.execs = [];
  config.database.adapter = 'sqlite';
  runMigrations.mockResolvedValue(undefined);
});

// The route writes DB_* into the environment; restore it so nothing downstream
// (notably the integration harness, which reads DB_NAME) sees the wizard's values.
const originalEnv = { ...process.env };

afterEach(() => {
  Object.assign(config.database, original);
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('DB_') && !(key in originalEnv)) delete process.env[key];
  }
  Object.assign(process.env, originalEnv);
});

describe('GET /api/setup/status on SQLite', () => {
  it('reports a fresh file as needing setup', async () => {
    sqlite.usersTableExists = false;

    const { body } = await request(app).get('/api/setup/status');

    expect(body.data).toMatchObject({ isInitialized: false, hasAdminUser: false, needsSetup: true, databaseAdapter: 'sqlite' });
  });

  it('reports a provisioned install as set up', async () => {
    sqlite.adminCount = 1;

    const { body } = await request(app).get('/api/setup/status');

    expect(body.data).toMatchObject({ isInitialized: true, hasAdminUser: true, needsSetup: false });
  });
  it('fails closed with 503 when the admin count cannot be read', async () => {
    sqlite.countThrows = true;

    const status = await request(app).get('/api/setup/status');
    const complete = await request(app).post('/api/setup/complete').send(SETUP);

    expect(status.status).toBe(503);
    expect(complete.status).toBe(503);
    expect(inserts('users')).toHaveLength(0);
  });
});

describe('POST /api/setup/complete on SQLite', () => {
  it('creates the admin inside BEGIN IMMEDIATE and commits', async () => {
    await request(app).post('/api/setup/complete').send(SETUP);

    expect(sqlite.execs).toEqual(['BEGIN IMMEDIATE', 'COMMIT']);
  });

  it('answers 409 and rolls back when another setup created an admin after the guard passed', async () => {
    sqlite.countSequence = [0, 1];

    const response = await request(app).post('/api/setup/complete').send(SETUP);

    expect(response.status).toBe(409);
    expect(sqlite.execs).toEqual(['BEGIN IMMEDIATE', 'ROLLBACK']);
    expect(inserts('users')).toHaveLength(0);
  });
  it('creates the admin role and the admin, and links them', async () => {
    const response = await request(app).post('/api/setup/complete').send(SETUP);

    expect(response.status).toBe(200);
    expect(reset).not.toHaveBeenCalled();
    expect(inserts('roles')).toHaveLength(1);
    const [email, hash, name, status] = inserts('users')[0].args as string[];
    expect({ email, name, status }).toEqual({ email: 'owner@shop.test', name: 'Owner', status: 'active' });
    expect(hash).toMatch(/^\$2[aby]\$/);
    expect(inserts('user_roles')).toHaveLength(1);
  });

  it('reuses an existing admin role rather than creating a second', async () => {
    sqlite.adminRole = { id: 'role-hex' };

    await request(app).post('/api/setup/complete').send(SETUP);

    expect(inserts('roles')).toHaveLength(0);
    expect(inserts('user_roles')[0].args[1]).toBe('role-hex');
  });

  it('refuses to take over an existing account’s email, and links no role', async () => {
    sqlite.emailTaken = true;

    const response = await request(app).post('/api/setup/complete').send(SETUP);

    expect(response.status).toBe(409);
    expect(inserts('user_roles')).toHaveLength(0);
  });

  it('is closed once an admin exists', async () => {
    sqlite.adminCount = 1;

    expect((await request(app).post('/api/setup/complete').send(SETUP)).status).toBe(409);
    expect(runMigrations).not.toHaveBeenCalled();
  });

  it('links the admin role by the user’s id, not by a rowid', async () => {
    sqlite.adminRole = { id: 'role-hex' };

    await request(app).post('/api/setup/complete').send(SETUP);

    expect(typeof inserts('user_roles')[0].args[0]).toBe('string');
  });
});

describe('setup no longer repoints the server at another database', () => {
  it.each([
    ['a SQLite file', { adapter: 'sqlite', filename: './data/other.db' }],
    ['a Postgres host and credentials', { adapter: 'sqlite', host: 'db', user: 'u', password: 'p' }],
  ])('rejects %s with a pointer to the DB_* variables', async (_label, database) => {
    const response = await request(app).post('/api/setup/complete').send({ ...SETUP, database });

    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/DB_\* variables/);
    expect(runMigrations).not.toHaveBeenCalled();
    expect(inserts('users')).toHaveLength(0);
  });

  it('rejects an adapter that differs from the server’s own DB_ADAPTER', async () => {
    const response = await request(app)
      .post('/api/setup/complete')
      .send({ ...SETUP, database: { adapter: 'postgres' } });

    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/DB_ADAPTER/);
  });

  it('no longer offers a connection test', async () => {
    expect((await request(app).post('/api/setup/test-database').send({ adapter: 'sqlite' })).status).toBe(404);
  });
});
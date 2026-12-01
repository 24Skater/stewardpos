import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Request, Response, NextFunction } from 'express';

// The setup router pulls in config (which demands a 32-char JWT secret) and the real
// database service. Both are stubbed so the guard can be exercised in isolation.
const database: Record<string, unknown> = {
  adapter: 'postgres',
  host: 'db.internal',
  user: 'shop_app',
  password: 'pw',
  systemUser: 'shop_system',
  systemPassword: 'system-pw',
};
vi.mock('../../../config', () => ({
  default: {
    database,
    // The setup router reaches bcrypt through services/hashing, which reads the
    // cost factor at module load. A stub has to cover what the module tree
    // touches, not only what the assertions do.
    security: { bcryptRounds: 10 },
  },
}));

vi.mock('../../../services/database', () => ({
  default: {
    getAdapter: () => ({}),
  },
}));

// The real setupState runs, against a mocked driver: the guard reads as the system role.
const query = vi.fn();
const poolConfigs: Array<Record<string, unknown>> = [];
vi.mock('pg', () => ({
  Pool: class {
    constructor(cfg: Record<string, unknown>) {
      poolConfigs.push(cfg);
    }
    query = query;
    end = vi.fn().mockResolvedValue(undefined);
  },
}));

vi.mock('../../../utils/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('../../../services/migrator', () => ({ Migrator: vi.fn() }));
vi.mock('../../../services/seeder', () => ({ Seeder: vi.fn() }));

const { rejectIfAlreadySetUp } = await import('../setup');

function makeRes() {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
  };
  return res as unknown as Response & { statusCode: number; body: any };
}

/** Reply to the schema probe, then to the admin-count probe. */
function stubDb({ schemaExists, adminCount }: { schemaExists: boolean; adminCount: number }) {
  query.mockReset();
  query
    .mockResolvedValueOnce({ rows: [{ exists: schemaExists }] })
    .mockResolvedValueOnce({ rows: [{ count: String(adminCount) }] });
}

describe('rejectIfAlreadySetUp', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    poolConfigs.length = 0;
    database.host = 'db.internal';
    database.systemUser = 'shop_system';
    database.systemPassword = 'system-pw';
  });

  it('blocks setup with 409 once an admin account exists', async () => {
    stubDb({ schemaExists: true, adminCount: 1 });
    const res = makeRes();
    const next = vi.fn() as unknown as NextFunction;

    await rejectIfAlreadySetUp({} as Request, res, next);

    expect(res.statusCode).toBe(409);
    expect(next).not.toHaveBeenCalled();
  });

  it('allows setup on a migrated database that has no admin yet', async () => {
    stubDb({ schemaExists: true, adminCount: 0 });
    const res = makeRes();
    const next = vi.fn() as unknown as NextFunction;

    await rejectIfAlreadySetUp({} as Request, res, next);

    expect(next).toHaveBeenCalledOnce();
    expect(res.statusCode).toBe(0);
  });

  it('allows setup on a genuine first run where the schema does not exist', async () => {
    stubDb({ schemaExists: false, adminCount: 0 });
    const res = makeRes();
    const next = vi.fn() as unknown as NextFunction;

    await rejectIfAlreadySetUp({} as Request, res, next);

    expect(next).toHaveBeenCalledOnce();
  });

  it('never treats a missing host as a first run, since the driver would fall back to localhost', async () => {
    database.host = undefined;
    stubDb({ schemaExists: true, adminCount: 1 });
    const res = makeRes();
    const next = vi.fn() as unknown as NextFunction;

    await rejectIfAlreadySetUp({} as Request, res, next);

    expect(res.statusCode).toBe(409);
    expect(next).not.toHaveBeenCalled();
  });

  it('fails closed with 503 when there are no system credentials', async () => {
    database.systemUser = undefined;
    database.systemPassword = undefined;
    stubDb({ schemaExists: true, adminCount: 0 });
    const res = makeRes();
    const next = vi.fn() as unknown as NextFunction;

    await rejectIfAlreadySetUp({} as Request, res, next);

    expect(res.statusCode).toBe(503);
    expect(next).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });
  it('fails closed with 503 when a configured database is unreachable', async () => {
    // Opening the guard on a database error would let anyone who can make it error mint an admin.
    query.mockReset().mockRejectedValue(new Error('ECONNREFUSED'));
    const res = makeRes();
    const next = vi.fn() as unknown as NextFunction;

    await rejectIfAlreadySetUp({} as Request, res, next);

    expect(res.statusCode).toBe(503);
    expect(next).not.toHaveBeenCalled();
  });

  it('fails closed with 503 when the connection is refused for bad credentials', async () => {
    query.mockReset().mockRejectedValue(new Error('password authentication failed for user "shop_app"'));
    const res = makeRes();
    const next = vi.fn() as unknown as NextFunction;

    await rejectIfAlreadySetUp({} as Request, res, next);

    expect(res.statusCode).toBe(503);
  });

  it('fails closed when the admin count fails after the schema check passed', async () => {
    query.mockReset().mockResolvedValueOnce({ rows: [{ exists: true }] }).mockRejectedValueOnce(new Error('boom'));
    const res = makeRes();

    await rejectIfAlreadySetUp({} as Request, res, vi.fn() as unknown as NextFunction);

    expect(res.statusCode).toBe(503);
  });

  it('reads as the system role so it sees every organisation, never the owner', async () => {
    database.ownerUser = 'shop_owner';
    stubDb({ schemaExists: true, adminCount: 0 });

    await rejectIfAlreadySetUp({} as Request, makeRes(), vi.fn() as unknown as NextFunction);

    expect(poolConfigs[0]).toMatchObject({ user: 'shop_system', ssl: false });
    delete database.ownerUser;
  });

  it('looks for the users table only in the public or current schema', async () => {
    stubDb({ schemaExists: true, adminCount: 0 });

    await rejectIfAlreadySetUp({} as Request, makeRes(), vi.fn() as unknown as NextFunction);

    expect(String(query.mock.calls[0][0])).toContain("table_schema IN ('public', current_schema())");
  });
});
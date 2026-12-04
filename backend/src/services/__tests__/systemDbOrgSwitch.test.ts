import { describe, it, expect, vi, beforeEach } from 'vitest';

/** The two system-path reads T-62d adds, over a faked pool (the real statements run in the integration suite). */
const query = vi.fn();
vi.mock('pg', async (importOriginal) => ({
  ...(await importOriginal<typeof import('pg')>()),
  Pool: class {
    query = query;
    end = vi.fn();
  },
}));

vi.mock('../dbPools', () => ({ systemPoolConfig: () => ({}) }));

const { PostgresAdapter } = await import('../../adapters/db/PostgresAdapter');
const { findHandoffByTokenHash, listMembershipsForIdentity, closeSystemPool } = await import('../systemDb');

const postgres = Object.create(PostgresAdapter.prototype);
const sqlite = {} as never;
const ORG = '00000000-0000-4000-8000-0000000062a1';

beforeEach(() => query.mockReset());

describe('listMembershipsForIdentity', () => {
  it('returns the identity\'s active orgs with the row there, keyed by the identity only', async () => {
    query.mockResolvedValue({ rows: [{ user_id: 'u1', org_id: ORG, name: 'Alpha', slug: 'alpha' }] });

    expect(await listMembershipsForIdentity(postgres, 'ident-1')).toEqual([{ orgId: ORG, userId: 'u1', name: 'Alpha', slug: 'alpha' }]);
    expect(query).toHaveBeenCalledWith(expect.stringContaining("u.status = 'active'"), ['ident-1']);
  });

  it('is empty on a single-org adapter', async () => {
    expect(await listMembershipsForIdentity(sqlite, 'ident-1')).toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });
});

describe('findHandoffByTokenHash', () => {
  it('finds the code\'s org, or null', async () => {
    query.mockResolvedValueOnce({ rows: [{ id: 'h1', org_id: ORG }] }).mockResolvedValueOnce({ rows: [] });

    expect(await findHandoffByTokenHash(postgres, 'hash')).toEqual({ id: 'h1', orgId: ORG });
    expect(await findHandoffByTokenHash(postgres, 'other')).toBeNull();
  });

  it('finds nothing on a single-org adapter', async () => {
    expect(await findHandoffByTokenHash(sqlite, 'hash')).toBeNull();
  });
});

describe('teardown', () => {
  it('closes the pool', async () => {
    await closeSystemPool();
  });
});

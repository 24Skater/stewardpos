import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Pool } from 'pg';
import { orgScopedPool } from '../orgScopedPool';
import { OrgContextMissingError, runWithOrg } from '../../../services/orgContext';

const ORG = '5c5c5c5c-0000-4000-8000-000000000001';
const BEGIN_WITH_ORG = `BEGIN; SELECT set_config('app.org_id', '${ORG}', true)`;

const clientQuery = vi.fn();
const release = vi.fn();
const connect = vi.fn();
const fakePool = { connect } as unknown as Pool;

beforeEach(() => {
  clientQuery.mockReset();
  release.mockReset();
  connect.mockReset();
  clientQuery.mockImplementation(async (text: string) => ({ rows: [{ text }] }));
  connect.mockResolvedValue({ query: clientQuery, release });
});

const sent = () => clientQuery.mock.calls.map(([text]) => text);

describe('orgScopedPool.query', () => {
  it('sets the org and begins in one round trip, runs the statement, commits and releases', async () => {
    const pool = orgScopedPool(fakePool);

    const result = await runWithOrg(ORG, () => pool.query('SELECT * FROM products WHERE id = $1', ['p1']));

    expect(sent()).toEqual([BEGIN_WITH_ORG, 'SELECT * FROM products WHERE id = $1', 'COMMIT']);
    expect(clientQuery.mock.calls[1][1]).toEqual(['p1']);
    expect(result.rows).toEqual([{ text: 'SELECT * FROM products WHERE id = $1' }]);
    expect(release).toHaveBeenCalledWith();
  });

  it('rolls back and returns the connection to the pool when the statement fails', async () => {
    const failure = new Error('duplicate key');
    clientQuery.mockImplementation(async (text: string) => {
      if (text.startsWith('INSERT')) throw failure;
      return { rows: [] };
    });
    const pool = orgScopedPool(fakePool);

    await expect(runWithOrg(ORG, () => pool.query('INSERT INTO x VALUES (1)'))).rejects.toBe(failure);

    expect(sent()).toEqual([BEGIN_WITH_ORG, 'INSERT INTO x VALUES (1)', 'ROLLBACK']);
    expect(release).toHaveBeenCalledWith(undefined);
  });

  it('destroys the connection when the rollback itself fails', async () => {
    const failure = new Error('connection terminated');
    clientQuery.mockRejectedValue(failure);
    const pool = orgScopedPool(fakePool);

    await expect(runWithOrg(ORG, () => pool.query('SELECT 1'))).rejects.toBe(failure);
    expect(release).toHaveBeenCalledWith(failure);
  });

  it('throws without an org, before taking a connection', async () => {
    const pool = orgScopedPool(fakePool);

    await expect(pool.query('SELECT 1')).rejects.toBeInstanceOf(OrgContextMissingError);
    expect(connect).not.toHaveBeenCalled();
  });
});

describe('orgScopedPool.connect', () => {
  it('gives a client whose BEGIN also sets the org', async () => {
    const pool = orgScopedPool(fakePool);

    await runWithOrg(ORG, async () => {
      const client = await pool.connect();
      await client.query('BEGIN');
      await client.query('UPDATE x SET y = $1', [1]);
      await client.query('COMMIT');
      client.release();
    });

    expect(sent()).toEqual([BEGIN_WITH_ORG, 'UPDATE x SET y = $1', 'COMMIT']);
    expect(release).toHaveBeenCalled();
  });

  it.each(['end', 'END TRANSACTION', 'commit work', 'rollback', 'ABORT'])(
    'treats %j as ending the transaction, so release returns the client',
    async (finish) => {
      const pool = orgScopedPool(fakePool);

      await runWithOrg(ORG, async () => {
        const client = await pool.connect();
        await client.query('begin');
        await client.query(finish);
        client.release();
      });

      expect(sent()).toEqual([`begin; SELECT set_config('app.org_id', '${ORG}', true)`, finish]);
      expect(release).toHaveBeenCalledWith(undefined);
    }
  );

  it('destroys a client released inside a transaction instead of returning it', async () => {
    const pool = orgScopedPool(fakePool);

    await runWithOrg(ORG, async () => {
      const client = await pool.connect();
      await client.query('BEGIN');
      await client.query('UPDATE x SET y = 1');
      client.release();
    });

    expect(release).toHaveBeenCalledWith(expect.any(Error));
  });

  it('refuses a statement before BEGIN, which would run with no org set', async () => {
    const pool = orgScopedPool(fakePool);

    await runWithOrg(ORG, async () => {
      const client = await pool.connect();
      await expect(client.query('SELECT 1')).rejects.toThrow('must BEGIN');
    });
    expect(sent()).toEqual([]);
  });

  it('throws without an org, before taking a connection', async () => {
    const pool = orgScopedPool(fakePool);

    await expect(pool.connect()).rejects.toBeInstanceOf(OrgContextMissingError);
    expect(connect).not.toHaveBeenCalled();
  });
});

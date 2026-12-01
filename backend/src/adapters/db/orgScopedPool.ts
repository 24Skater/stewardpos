import type { Pool, PoolClient, QueryResult } from 'pg';
import { currentOrgId, isOrgId } from '../../services/orgContext';

/**
 * A pg Pool whose every statement runs in a transaction that has set `app.org_id` to the current org
 * (services/orgContext.ts). The adapter's call sites stay as written: `query` and `connect` keep pg's
 * shapes. With no org in context both throw before touching a connection; there is no default org.
 *
 * `set_config(..., true)` is transaction-local, so the setting cannot outlive the transaction and
 * leak to the next borrower of a pooled connection.
 */
export interface OrgScopedPool {
  query: Pool['query'];
  connect: () => Promise<PoolClient>;
  end: () => Promise<void>;
  /** The unscoped pool, for statements that read no table (testConnection). */
  raw: Pool;
}

function setOrg(orgId: string): string {
  // Interpolated because a multi-statement round trip cannot take parameters; checked here as well
  // as in runWithOrg, because this is the line that would make a bad value injectable.
  if (!isOrgId(orgId)) throw new Error('Organization id is not a UUID');
  return `SELECT set_config('app.org_id', '${orgId}', true)`;
}

function isStatement(text: unknown, keyword: 'BEGIN' | 'COMMIT' | 'ROLLBACK'): boolean {
  return typeof text === 'string' && new RegExp(`^\\s*${keyword}\\b`, 'i').test(text);
}

/**
 * A checked-out client whose `BEGIN` also sets the org. Any other statement before `BEGIN` throws:
 * it would run in its own implicit transaction with no org set.
 */
function scopedClient(client: PoolClient, orgId: string): PoolClient {
  let inTransaction = false;
  const query = async (text: unknown, values?: unknown[]): Promise<QueryResult> => {
    if (isStatement(text, 'BEGIN')) {
      // The caller's own BEGIN text (isolation level and all), then the org, in one round trip.
      await client.query(`${text}; ${setOrg(orgId)}`);
      inTransaction = true;
      return { command: 'BEGIN', rowCount: null, oid: 0, rows: [], fields: [] };
    }
    if (isStatement(text, 'COMMIT') || isStatement(text, 'ROLLBACK')) {
      inTransaction = false;
      return client.query(text as string);
    }
    if (!inTransaction) throw new Error('A checked-out client must BEGIN before it runs a statement');
    return client.query(text as string, values);
  };
  return new Proxy(client, {
    get(target, prop, receiver) {
      if (prop === 'query') return query;
      const value: unknown = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export function orgScopedPool(pool: Pool): OrgScopedPool {
  const query = async (text: string, values?: unknown[]): Promise<QueryResult> => {
    const orgId = currentOrgId();
    const begin = `BEGIN; ${setOrg(orgId)}`;
    const client = await pool.connect();
    try {
      await client.query(begin);
      const result = await client.query(text, values);
      await client.query('COMMIT');
      client.release();
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      // Destroyed rather than returned: the connection may be in a state the next borrower must not inherit.
      client.release(error instanceof Error ? error : true);
      throw error;
    }
  };

  return {
    query: query as unknown as Pool['query'],
    connect: async () => {
      const orgId = currentOrgId();
      setOrg(orgId);
      return scopedClient(await pool.connect(), orgId);
    },
    end: () => pool.end(),
    raw: pool,
  };
}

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

// Postgres spellings, any case: END [WORK | TRANSACTION] is COMMIT, ABORT is ROLLBACK.
const STATEMENT = {
  begin: /^\s*(BEGIN|START\s+TRANSACTION)\b/i,
  finish: /^\s*(COMMIT|END|ROLLBACK|ABORT)\b/i,
};

function isStatement(text: unknown, kind: keyof typeof STATEMENT): boolean {
  return typeof text === 'string' && STATEMENT[kind].test(text);
}

/**
 * A checked-out client whose `BEGIN` also sets the org. Any other statement before `BEGIN` throws:
 * it would run in its own implicit transaction with no org set.
 */
function scopedClient(client: PoolClient, orgId: string): PoolClient {
  let inTransaction = false;
  const query = async (text: unknown, values?: unknown[]): Promise<QueryResult> => {
    if (isStatement(text, 'begin')) {
      // The caller's own BEGIN text (isolation level and all), then the org, in one round trip. Marked
      // first, so a BEGIN that half-fails still leaves the client to be destroyed if it is not rolled back.
      inTransaction = true;
      await client.query(`${text}; ${setOrg(orgId)}`);
      return { command: 'BEGIN', rowCount: null, oid: 0, rows: [], fields: [] };
    }
    if (isStatement(text, 'finish')) {
      // Cleared only once it succeeds: a COMMIT or ROLLBACK that fails leaves the client to be destroyed.
      const result = await client.query(text as string);
      inTransaction = false;
      return result;
    }
    if (!inTransaction) throw new Error('A checked-out client must BEGIN before it runs a statement');
    return client.query(text as string, values);
  };
  // Released mid-transaction (a missed COMMIT): destroyed, never returned, so the next borrower cannot
  // inherit an open transaction and its org. Closing the connection rolls that transaction back.
  const release = (error?: Error | boolean): void => {
    const abandoned = inTransaction;
    inTransaction = false;
    client.release(abandoned ? new Error('Client released inside a transaction') : error);
  };
  return new Proxy(client, {
    get(target, prop, receiver) {
      if (prop === 'query') return query;
      if (prop === 'release') return release;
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
      // A failed statement (a unique violation, say) leaves a healthy connection once rolled back. Only one
      // that cannot even roll back is destroyed rather than handed to the next borrower.
      const rolledBack = await client.query('ROLLBACK').then(
        () => true,
        () => false
      );
      client.release(rolledBack ? undefined : error instanceof Error ? error : true);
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

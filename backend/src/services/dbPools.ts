import { Pool, type PoolConfig } from 'pg';
import config from '../config';

function connection(user?: string, password?: string): PoolConfig {
  const { host, port, name } = config.database;
  // ssl matches DatabaseService, which builds the main adapter with ssl off.
  return { host, port, database: name, user, password, ssl: false };
}

/** The unprivileged app role (DB_USER): what the server runs as. */
export const appPoolConfig = (): PoolConfig => connection(config.database.user, config.database.password);

/**
 * The BYPASSRLS system role (DB_SYSTEM_*). Fails closed when it is not configured, because callers use
 * it for checks that must see every organisation's rows (is any admin present at all).
 */
export function systemPoolConfig(): PoolConfig {
  const { systemUser, systemPassword } = config.database;
  if (!systemUser || !systemPassword) {
    throw new Error('DB_SYSTEM_USER and DB_SYSTEM_PASSWORD are not set, so this check cannot be made safely.');
  }
  return connection(systemUser, systemPassword);
}

/** A short-lived pool: these callers are rare (setup, startup), so there is nothing to keep warm. */
export async function withPool<T>(cfg: PoolConfig, fn: (pool: Pool) => Promise<T>): Promise<T> {
  const pool = new Pool(cfg);
  try {
    return await fn(pool);
  } finally {
    await pool.end();
  }
}

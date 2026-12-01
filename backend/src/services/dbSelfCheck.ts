import type { Pool } from 'pg';
import config from '../config';
import { appPoolConfig, withPool } from './dbPools';
import { assertPowerless } from './dbRoles';

/**
 * Startup check, before the port opens: the role this server connects as must be powerless.
 *
 * The entrypoint strips the owner's credentials from the running server, but nothing stops DB_USER
 * from simply naming the owner or a superuser, which would hand row-level security (and the schema)
 * to whoever compromises the server. Refuse to start rather than run that way.
 */
export async function assertAppRoleIsSafe(): Promise<void> {
  if (config.database.adapter !== 'postgres') return;

  await withPool(appPoolConfig(), async (pool) => {
    const { rows } = await pool.query<{ name: string; rolsuper: boolean; rolbypassrls: boolean }>(
      'SELECT current_user AS name, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user'
    );
    const me = rows[0];
    if (!me) throw new Error('Could not read the database role this server connected as.');
    const fail = (why: string) =>
      new Error(
        `DB_USER "${me.name}" is not a safe role for the running server: ${why}. ` +
          'DB_USER must be an unprivileged role that owns nothing (the migrator creates one); see docs/guides/upgrade.md.'
      );

    if (me.rolsuper) throw fail('it is a superuser');
    if (me.rolbypassrls) throw fail('it bypasses row-level security');
    try {
      await assertPowerless(pool, [me.name]);
    } catch (error) {
      throw fail(error instanceof Error ? error.message : 'it is a member of another role or owns objects');
    }

    const unprotected = await tablesWithoutTenantIsolation(pool);
    if (unprotected.length > 0) {
      throw new Error(
        `Row-level security is not in force on: ${unprotected.join(', ')}. ` +
          'Each needs ENABLE and FORCE ROW LEVEL SECURITY and the tenant_isolation policy; run the migrator (migration 057).'
      );
    }
  });
}

/**
 * Tenant tables (every public table with org_id, plus organizations) missing RLS, FORCE or the policy:
 * a half-migrated database would serve every org's rows to every request, so it must not start.
 */
async function tablesWithoutTenantIsolation(pool: Pick<Pool, 'query'>): Promise<string[]> {
  const { rows } = await pool.query<{ name: string }>(
    `SELECT c.relname AS name FROM pg_class c
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
        AND (c.relname = 'organizations'
             OR EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped))
        AND NOT (c.relrowsecurity AND c.relforcerowsecurity
                 AND EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'tenant_isolation'))
      ORDER BY 1`
  );
  return rows.map((r) => r.name);
}

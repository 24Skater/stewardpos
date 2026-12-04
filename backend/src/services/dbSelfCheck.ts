import type { Pool } from 'pg';
import config from '../config';
import { appPoolConfig, withPool } from './dbPools';
import { assertPowerless, SYSTEM_ONLY_TABLES } from './dbRoles';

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

    const { rows: reachable } = await pool.query<{ name: string }>(
      `SELECT t AS name FROM unnest($1::text[]) t
        WHERE to_regclass('public.' || t) IS NOT NULL
          AND (has_table_privilege('public.' || t, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
               OR has_any_column_privilege('public.' || t, 'SELECT, INSERT, UPDATE, REFERENCES'))`,
      [SYSTEM_ONLY_TABLES]
    );
    if (reachable.length > 0) {
      throw fail(`it holds privileges on ${reachable.map((r) => r.name).join(', ')}, which only the system role may reach; run the migrator`);
    }

    const unprotected = await tablesWithoutTenantIsolation(pool);
    if (unprotected.length > 0) {
      throw new Error(
        `Row-level security is not in force as migration 057 sets it on: ${unprotected.join(', ')}. ` +
          'Each tenant table needs ENABLE and FORCE ROW LEVEL SECURITY and exactly one policy, tenant_isolation, ' +
          'and no other public table may carry a policy; run the migrator, and drop any policy added by hand.'
      );
    }
  });
}

/**
 * The tenant policy's expression as Postgres stores it (pg_policies.qual and with_check), with the key
 * column (org_id, or id on organizations) for %s. Compared as text, so any rewrite of it fails the check.
 */
const TENANT_POLICY = "(%s = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)";

/**
 * Tables whose row-level security is not exactly what migration 057 sets: a tenant table (every public
 * table with org_id, plus organizations) without ENABLE, FORCE, or with anything but the one
 * tenant_isolation policy; and any other public table with a policy at all. Permissive policies OR
 * together, so a second one, or the same name with a looser expression, would open every org.
 */
async function tablesWithoutTenantIsolation(pool: Pick<Pool, 'query'>): Promise<string[]> {
  const { rows } = await pool.query<{ name: string }>(
    `WITH t AS (
       SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
              CASE WHEN c.relname = 'organizations' THEN 'id' ELSE 'org_id' END AS key,
              c.relname = 'organizations'
                OR EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped) AS tenant
         FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
     )
     SELECT t.relname AS name FROM t
      WHERE t.tenant AND NOT (
        t.relrowsecurity AND t.relforcerowsecurity
        AND (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = t.relname) = 1
        AND EXISTS (SELECT 1 FROM pg_policies p
                     WHERE p.schemaname = 'public' AND p.tablename = t.relname AND p.policyname = 'tenant_isolation'
                       AND p.cmd = 'ALL' AND p.permissive = 'PERMISSIVE' AND p.roles = '{public}'
                       AND p.qual = format($1, t.key) AND p.with_check = format($1, t.key)))
     UNION
     SELECT t.relname FROM t
      WHERE NOT t.tenant AND EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = t.relname)
     ORDER BY 1`,
    [TENANT_POLICY]
  );
  return rows.map((r) => r.name);
}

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
  });
}

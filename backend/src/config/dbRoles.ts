/** Postgres role names are interpolated into DDL (quoted), so keep them to a plain, safe shape. */
export const ROLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;

interface DbRoleSettings {
  adapter: string;
  host?: string;
  name?: string;
  user?: string;
  password?: string;
  ownerUser?: string;
  ownerPassword?: string;
  systemUser?: string;
  systemPassword?: string;
}

/**
 * A configured Postgres install must name three distinct roles. Refusing here, rather than falling
 * back to the owner, is the point: an app that quietly connects as the owner is exactly what row-level
 * security cannot defend against.
 *
 * Postgres requires its connection settings outright. A missing DB_HOST is not "not configured yet": the
 * driver falls back to PGHOST or localhost, so the server would quietly use a database nobody named.
 */
export function assertDistinctDbRoles(db: DbRoleSettings): void {
  if (db.adapter !== 'postgres') return;

  // The running server only needs the app role. The owner and system credentials are optional here:
  // the entrypoint strips the owner's after migrating, and the migrator checks for its own.
  const missing = ([['DB_HOST', db.host], ['DB_NAME', db.name], ['DB_USER', db.user], ['DB_PASSWORD', db.password]] as const)
    .filter(([, value]) => !value)
    .map(([name]) => name);
  if (missing.length > 0) {
    throw new Error(`Postgres needs its connection settings; not set: ${missing.join(', ')}. See docs/guides/upgrade.md.`);
  }

  if (db.ownerUser && db.ownerUser === db.user) {
    throw new Error(
      'DB_OWNER_USER and DB_USER must be different roles. DB_USER is the unprivileged app role; ' +
        'DB_OWNER_USER runs migrations. An app that connects as the owner bypasses row-level security.'
    );
  }
  const names = [db.user, db.ownerUser, db.systemUser].filter(Boolean);
  if (new Set(names).size !== names.length) {
    throw new Error('DB_USER, DB_OWNER_USER and DB_SYSTEM_USER must all be different roles.');
  }
  for (const [name, value] of [['DB_USER', db.user], ['DB_SYSTEM_USER', db.systemUser]]) {
    if (value && !ROLE_NAME.test(value)) {
      throw new Error(`${name} must be letters, digits and underscores only (max 63, not starting with a digit).`);
    }
  }
}

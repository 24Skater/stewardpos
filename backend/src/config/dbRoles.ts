/** Postgres role names are interpolated into DDL (quoted), so keep them to a plain, safe shape. */
export const ROLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;

interface DbRoleSettings {
  adapter: string;
  host?: string;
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
 * security cannot defend against. Not enforced until a host is set, so an unconfigured process (the
 * first-run wizard, unit tests) still loads.
 */
export function assertDistinctDbRoles(db: DbRoleSettings): void {
  if (db.adapter !== 'postgres' || !db.host) return;

  const missing = (
    [
      ['DB_USER', db.user], ['DB_PASSWORD', db.password],
      ['DB_OWNER_USER', db.ownerUser], ['DB_OWNER_PASSWORD', db.ownerPassword],
      ['DB_SYSTEM_USER', db.systemUser], ['DB_SYSTEM_PASSWORD', db.systemPassword],
    ] as const
  ).filter(([, value]) => !value).map(([name]) => name);
  if (missing.length > 0) {
    throw new Error(`Postgres needs separate owner, app and system roles; not set: ${missing.join(', ')}. See docs/guides/upgrade.md.`);
  }

  if (db.ownerUser === db.user) {
    throw new Error(
      'DB_OWNER_USER and DB_USER must be different roles. DB_USER is the unprivileged app role; ' +
        'DB_OWNER_USER runs migrations. An app that connects as the owner bypasses row-level security.'
    );
  }
  const names = [db.user, db.ownerUser, db.systemUser];
  if (new Set(names).size !== 3) {
    throw new Error('DB_USER, DB_OWNER_USER and DB_SYSTEM_USER must all be different roles.');
  }
  for (const [name, value] of [['DB_USER', db.user], ['DB_SYSTEM_USER', db.systemUser]]) {
    if (!ROLE_NAME.test(value as string)) {
      throw new Error(`${name} must be letters, digits and underscores only (max 63, not starting with a digit).`);
    }
  }
}

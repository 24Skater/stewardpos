import type { Pool } from 'pg';
import { ROLE_NAME } from '../config/dbRoles';

export interface RoleSpec {
  name: string;
  password: string;
  /** The system role reads across tenants; the app role never does. */
  bypassRls: boolean;
}

export interface RolePlan {
  database: string;
  app: RoleSpec;
  system: RoleSpec;
}

/** `format('%I'/'%L')` runs server-side, so identifiers and the password are quoted by Postgres itself. */
async function run(pool: Pool, template: string, ...args: string[]): Promise<void> {
  const { rows } = await pool.query<{ sql: string }>('SELECT format($1, VARIADIC $2::text[]) AS sql', [template, args]);
  await pool.query(rows[0].sql);
}

async function upsertRole(pool: Pool, role: RoleSpec): Promise<void> {
  if (!ROLE_NAME.test(role.name)) throw new Error(`Invalid database role name "${role.name}"`);
  if (!role.password) throw new Error(`No password given for database role "${role.name}"`);

  const exists = await pool.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role.name]);
  const verb = exists.rowCount ? 'ALTER' : 'CREATE';
  const bypass = role.bypassRls ? 'BYPASSRLS' : 'NOBYPASSRLS';
  // Never logged: the password only ever travels as a bound parameter to format().
  await run(pool, `${verb} ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION ${bypass} PASSWORD %L`, role.name, role.password);
}

async function grantTo(pool: Pool, database: string, role: string): Promise<void> {
  await run(pool, 'GRANT CONNECT ON DATABASE %I TO %I', database, role);
  await run(pool, 'GRANT USAGE ON SCHEMA public TO %I', role);
  await run(pool, 'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO %I', role);
  await run(pool, 'GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO %I', role);
  // Objects the current (owner) role creates later, so a new migration needs no hand-written grant.
  await run(pool, 'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I', role);
  await run(pool, 'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE ON SEQUENCES TO %I', role);
}

/**
 * Create or update the app and system roles and re-apply their grants. Idempotent, and run on every
 * migrate so tables added by a migration are covered. Must be called on an owner connection.
 */
export async function provisionRoles(pool: Pool, plan: RolePlan): Promise<void> {
  for (const role of [plan.app, plan.system]) {
    await upsertRole(pool, role);
    await grantTo(pool, plan.database, role.name);
  }
}

import type { Pool, PoolClient } from 'pg';

type Db = Pool | PoolClient;
import { ROLE_NAME } from '../config/dbRoles';
import { scramSha256Verifier } from './scram';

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

/** `format('%I'/'%L')` runs server-side, so identifiers and literals are quoted by Postgres itself. */
async function run(pool: Db, template: string, ...args: string[]): Promise<void> {
  const { rows } = await pool.query<{ sql: string }>('SELECT format($1, VARIADIC $2::text[]) AS sql', [template, args]);
  await pool.query(rows[0].sql);
}

/**
 * These roles must stay powerless. A role that already belongs to another role (say pg_read_all_data or
 * the owner) or owns objects would carry privileges the grants below do not account for, so refuse
 * rather than quietly adopt it. Typical cause: DB_USER pointed at an existing, more privileged role.
 */
export async function assertPowerless(pool: Db, names: string[]): Promise<void> {
  const { rows } = await pool.query<{ role: string; why: string }>(
    `SELECT r.rolname AS role, 'is a member of ' || g.rolname AS why
       FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member JOIN pg_roles g ON g.oid = m.roleid
      WHERE r.rolname = ANY($1)
     UNION ALL SELECT r.rolname, 'owns table/sequence/view ' || c.relname
       FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE r.rolname = ANY($1)
     UNION ALL SELECT r.rolname, 'owns function ' || p.proname
       FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner WHERE r.rolname = ANY($1)
     UNION ALL SELECT r.rolname, 'owns schema ' || n.nspname
       FROM pg_namespace n JOIN pg_roles r ON r.oid = n.nspowner WHERE r.rolname = ANY($1)
     UNION ALL SELECT r.rolname, 'owns database ' || d.datname
       FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba WHERE r.rolname = ANY($1)`,
    [names]
  );
  if (rows.length > 0) {
    const detail = rows.map((r) => `"${r.role}" ${r.why}`).join('; ');
    throw new Error(
      `Refusing to use an existing role that is not powerless: ${detail}. ` +
        'The app and system roles must be members of no role and own nothing; choose different DB_USER / DB_SYSTEM_USER names.'
    );
  }
}

async function upsertRole(pool: Db, role: RoleSpec): Promise<void> {
  if (!ROLE_NAME.test(role.name)) throw new Error(`Invalid database role name "${role.name}"`);
  if (!role.password) throw new Error(`No password given for database role "${role.name}"`);

  const exists = await pool.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role.name]);
  const verb = exists.rowCount ? 'ALTER' : 'CREATE';
  const bypass = role.bypassRls ? 'BYPASSRLS' : 'NOBYPASSRLS';
  // A SCRAM verifier, never the plaintext, so the password cannot be captured from statement logs.
  await run(
    pool,
    `${verb} ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION ${bypass} PASSWORD %L`,
    role.name,
    scramSha256Verifier(role.password)
  );
}

async function grantTo(pool: Db, database: string, owner: string, role: string): Promise<void> {
  await run(pool, 'GRANT CONNECT ON DATABASE %I TO %I', database, role);
  await run(pool, 'GRANT USAGE ON SCHEMA public TO %I', role);
  await run(pool, 'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO %I', role);
  await run(pool, 'GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO %I', role);
  // Objects the owner creates later, so a new migration needs no hand-written grant. Named FOR ROLE so
  // it holds whichever role happens to run the migrator.
  await run(pool, 'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I', owner, role);
  await run(pool, 'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT USAGE ON SEQUENCES TO %I', owner, role);
}

/**
 * Create or update the app and system roles and re-apply their grants. Idempotent, and run on every
 * migrate so tables added by a migration are covered. Must be called on an owner connection.
 */
export async function provisionRoles(pool: Pool, plan: RolePlan): Promise<void> {
  // One transaction: the blanket grant below and the SYSTEM_ONLY_TABLES revoke land together, so the
  // app role never holds a privilege on those tables, even for a moment or after a failure in between.
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await provisionIn(client, plan);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function provisionIn(pool: PoolClient, plan: RolePlan): Promise<void> {
  await assertPowerless(pool, [plan.app.name, plan.system.name]);

  // Before PostgreSQL 15 every role could create tables in `public` through PUBLIC; close that so the
  // app role cannot create or alter schema on any supported version. A no-op where already revoked.
  await run(pool, 'REVOKE CREATE ON SCHEMA public FROM PUBLIC');

  const { rows } = await pool.query<{ owner: string }>('SELECT current_user AS owner');
  for (const role of [plan.app, plan.system]) {
    await upsertRole(pool, role);
    await grantTo(pool, plan.database, rows[0].owner, role.name);
  }
  // grantTo covers every table, these included; take them back so only the system role reaches them.
  for (const table of SYSTEM_ONLY_TABLES) {
    if ((await pool.query('SELECT to_regclass($1) AS t', [`public.${table}`])).rows[0].t) {
      await run(pool, 'REVOKE ALL ON TABLE %I FROM %I', table, plan.app.name);
    }
  }
}

/** Global tables with no org_id that hold credentials: system role only (T-62, migration 069). */
export const SYSTEM_ONLY_TABLES = ['identities'];

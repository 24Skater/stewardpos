import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { connect, type Harness } from './harness';
import config from '../../../../config';
import { Migrator } from '../../../../services/migrator';

/**
 * The owner / app / system split (T-47). The whole suite already runs as the app role, which proves it
 * has the DML it needs; this file proves the other half: what it must NOT be able to do, and that
 * creating the roles is repeatable.
 */
let h: Harness;
let app: Pool;
let ownerPool: Pool;

const appUser = process.env.DB_USER ?? 'stewardpos_app';
const systemUser = process.env.DB_SYSTEM_USER ?? 'stewardpos_system';

beforeAll(async () => {
  h = await connect();
  ownerPool = new Pool({
    host: process.env.DB_HOST ?? 'localhost',
    port: Number(process.env.DB_PORT ?? 5432),
    database: process.env.DB_NAME,
    user: process.env.DB_OWNER_USER ?? 'postgres',
    password: process.env.DB_OWNER_PASSWORD ?? 'postgres',
  });
  app = new Pool({
    host: process.env.DB_HOST ?? 'localhost',
    port: Number(process.env.DB_PORT ?? 5432),
    database: process.env.DB_NAME,
    user: appUser,
    password: process.env.DB_PASSWORD ?? 'stewardpos_app',
  });
}, 30_000);

afterAll(async () => {
  await app?.end();
  await ownerPool?.end();
  await h?.close();
});

async function roleFlags(name: string) {
  const { rows } = await h.query(
    'SELECT rolcanlogin, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = $1',
    [name]
  );
  return rows[0];
}

describe('database roles', () => {
  it('app can log in, is not a superuser, and cannot bypass row-level security', async () => {
    expect(await roleFlags(appUser)).toMatchObject({
      rolcanlogin: true,
      rolsuper: false,
      rolbypassrls: false,
      rolcreatedb: false,
      rolcreaterole: false,
    });
  });

  it('system can log in and bypasses row-level security, but is not a superuser', async () => {
    expect(await roleFlags(systemUser)).toMatchObject({ rolcanlogin: true, rolsuper: false, rolbypassrls: true });
  });

  it('the migrator creates the roles idempotently: a second and third run change nothing', async () => {
    const before = await h.query('SELECT COUNT(*)::int AS n FROM pg_roles');
    for (let run = 0; run < 2; run++) {
      const migrator = new Migrator();
      try {
        await migrator.runMigrations();
      } finally {
        await migrator.close();
      }
    }
    const after = await h.query('SELECT COUNT(*)::int AS n FROM pg_roles');

    expect(after.rows[0].n).toBe(before.rows[0].n);
    // The password still works after being re-applied.
    await expect(app.query('SELECT 1')).resolves.toBeTruthy();
  }, 60_000);

  it('the app role owns nothing', async () => {
    const { rows } = await h.query(
      `SELECT count(*)::int AS n FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner
       WHERE r.rolname = $1 AND c.relnamespace = 'public'::regnamespace`,
      [appUser]
    );

    expect(rows[0].n).toBe(0);
  });

  it('covers a table created after the roles, through default privileges', async () => {
    await h.query('CREATE TABLE IF NOT EXISTS t47_probe (id int)');
    try {
      await expect(app.query('INSERT INTO t47_probe VALUES (1)')).resolves.toBeTruthy();
    } finally {
      await h.query('DROP TABLE t47_probe');
    }
  });
});

describe('role provisioning safety', () => {
  const plan = (appName: string) => ({
    database: process.env.DB_NAME as string,
    app: { name: appName, password: 'pw-for-t47-probe', bypassRls: false },
    system: { name: systemUser, password: process.env.DB_SYSTEM_PASSWORD ?? 'stewardpos_system', bypassRls: true },
  });

  async function dropRole(name: string) {
    await h.query(`DROP OWNED BY ${name}`).catch(() => undefined);
    await h.query(`DROP ROLE IF EXISTS ${name}`);
  }

  it('refuses an existing role that is a member of another role', async () => {
    const { provisionRoles } = await import('../../../../services/dbRoles');
    await h.query('CREATE ROLE t47_member LOGIN');
    await h.query('GRANT pg_read_all_data TO t47_member');
    try {
      await expect(provisionRoles(ownerPool, plan('t47_member'))).rejects.toThrow(/member of pg_read_all_data/);
    } finally {
      await dropRole('t47_member');
    }
  });

  it('refuses an existing role that owns objects', async () => {
    const { provisionRoles } = await import('../../../../services/dbRoles');
    await h.query('CREATE ROLE t47_owner LOGIN');
    await h.query('CREATE TABLE t47_owned (id int)');
    await h.query('ALTER TABLE t47_owned OWNER TO t47_owner');
    try {
      await expect(provisionRoles(ownerPool, plan('t47_owner'))).rejects.toThrow(/owns table\/sequence\/view t47_owned/);
    } finally {
      await h.query('DROP TABLE t47_owned');
      await dropRole('t47_owner');
    }
  });

  it('stores a SCRAM verifier, and the verifier the server would compute for the same salt is identical', async () => {
    const { scramSha256Verifier } = await import('../../../../services/scram');
    const { rows } = await h.query('SELECT rolpassword FROM pg_authid WHERE rolname = $1', [appUser]);
    const stored = String(rows[0].rolpassword);
    const [, rest] = stored.split('$');
    const salt = Buffer.from(rest.split(':')[1], 'base64');

    expect(stored).toMatch(/^SCRAM-SHA-256\$4096:/);
    expect(scramSha256Verifier(process.env.DB_PASSWORD ?? 'stewardpos_app', salt)).toBe(stored);
  });

  it('refuses an existing role that owns a database', async () => {
    const { provisionRoles } = await import('../../../../services/dbRoles');
    await h.query('CREATE ROLE t47_dbowner LOGIN');
    await h.query('CREATE DATABASE t47_owned_db OWNER t47_dbowner');
    try {
      await expect(provisionRoles(ownerPool, plan('t47_dbowner'))).rejects.toThrow(/owns database t47_owned_db/);
    } finally {
      await h.query('DROP DATABASE t47_owned_db');
      await dropRole('t47_dbowner');
    }
  });

  it('closes CREATE on the public schema to PUBLIC', async () => {
    const { rows } = await h.query("SELECT has_schema_privilege('public', 'public', 'CREATE') AS can");

    expect(rows[0].can).toBe(false);
  });
});

describe('what the app role cannot do', () => {
  it('cannot CREATE TABLE', async () => {
    await expect(app.query('CREATE TABLE t47_nope (id int)')).rejects.toThrow(/permission denied/);
  });

  it('cannot TRUNCATE', async () => {
    await expect(app.query('TRUNCATE TABLE products')).rejects.toThrow(/permission denied/);
  });

  it('cannot ALTER a table', async () => {
    await expect(app.query('ALTER TABLE products ADD COLUMN t47_nope int')).rejects.toThrow(/must be owner/);
  });

  it('cannot create a role', async () => {
    await expect(app.query('CREATE ROLE t47_nope')).rejects.toThrow(/permission denied/);
  });

  it('cannot read or write identities, with or without an org, and a migrate re-run keeps it so (T-62a)', async () => {
    const tryAll = async () => {
      await expect(app.query('SELECT id FROM identities')).rejects.toThrow(/permission denied/);
      await expect(app.query('UPDATE identities SET session_version = 0')).rejects.toThrow(/permission denied/);
      const client = await app.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.org_id', '00000000-0000-0000-0000-000000000001', true)`);
        await expect(client.query('SELECT id FROM identities')).rejects.toThrow(/permission denied/);
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    };
    await tryAll();
    const migrator = new Migrator();
    try {
      await migrator.runMigrations();
    } finally {
      await migrator.close();
    }
    await tryAll();
  }, 60_000);

  it('cannot link a users row to an identity: only the system path may (T-62a)', async () => {
    const client = await app.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.org_id', '00000000-0000-0000-0000-000000000001', true)`);
      await expect(
        client.query(`INSERT INTO users (email, password_hash, name, identity_id) VALUES ('t62a@x.test', 'h', 'n', gen_random_uuid())`)
      ).rejects.toThrow(/set only through the system path/);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});

describe('the startup self-check', () => {
  const original = { ...config.database };
  afterAll(() => {
    Object.assign(config.database, original);
  });

  async function check() {
    const { assertAppRoleIsSafe } = await import('../../../../services/dbSelfCheck');
    return assertAppRoleIsSafe();
  }

  it('accepts the configured app role', async () => {
    await expect(check()).resolves.toBeUndefined();
  });

  it('refuses a DB_USER that is the owner superuser, naming DB_USER', async () => {
    config.database.user = process.env.DB_OWNER_USER ?? 'postgres';
    config.database.password = process.env.DB_OWNER_PASSWORD ?? 'postgres';
    try {
      await expect(check()).rejects.toThrow(/DB_USER "postgres" is not a safe role.*superuser/);
    } finally {
      Object.assign(config.database, original);
    }
  });

  it('refuses a DB_USER that bypasses row-level security', async () => {
    config.database.user = systemUser;
    config.database.password = process.env.DB_SYSTEM_PASSWORD ?? 'stewardpos_system';
    try {
      await expect(check()).rejects.toThrow(/bypasses row-level security/);
    } finally {
      Object.assign(config.database, original);
    }
  });

  it('refuses a DB_USER that is a member of another role', async () => {
    await h.query("CREATE ROLE t47_member2 LOGIN PASSWORD 'pw-t47'");
    await h.query('GRANT pg_read_all_data TO t47_member2');
    config.database.user = 't47_member2';
    config.database.password = 'pw-t47';
    try {
      await expect(check()).rejects.toThrow(/DB_USER "t47_member2".*member of pg_read_all_data/);
    } finally {
      Object.assign(config.database, original);
      await h.query('DROP ROLE t47_member2');
    }
  });

  it('refuses a database where a tenant table is not forced or lacks the policy, naming it (T-50)', async () => {
    await h.query('ALTER TABLE quick_keys NO FORCE ROW LEVEL SECURITY');
    await h.query('DROP POLICY tenant_isolation ON organizations');
    try {
      await expect(check()).rejects.toThrow(/not in force as migration 057 sets it on: organizations, quick_keys\./);
    } finally {
      await h.query('ALTER TABLE quick_keys FORCE ROW LEVEL SECURITY');
      await h.query(
        `CREATE POLICY tenant_isolation ON organizations FOR ALL
           USING (id = NULLIF(current_setting('app.org_id', true), '')::uuid)
           WITH CHECK (id = NULLIF(current_setting('app.org_id', true), '')::uuid)`
      );
    }
    await expect(check()).resolves.toBeUndefined();
  });

  const restoreTenantPolicy = (table: string) =>
    h.query(
      `DROP POLICY IF EXISTS tenant_isolation ON ${table};
       CREATE POLICY tenant_isolation ON ${table} FOR ALL
         USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
         WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)`
    );

  it('refuses a tenant_isolation policy rewritten to USING (true)', async () => {
    await h.query('DROP POLICY tenant_isolation ON quick_keys');
    await h.query('CREATE POLICY tenant_isolation ON quick_keys FOR ALL USING (true) WITH CHECK (true)');
    try {
      await expect(check()).rejects.toThrow(/sets it on: quick_keys\./);
    } finally {
      await restoreTenantPolicy('quick_keys');
    }
    await expect(check()).resolves.toBeUndefined();
  });

  it.each([
    ['a table grant', `GRANT SELECT ON identities TO ${appUser}`, `REVOKE ALL ON identities FROM ${appUser}`],
    ['a column grant', `GRANT SELECT (email) ON identities TO ${appUser}`, `REVOKE ALL ON identities FROM ${appUser}`],
    ['a grant to PUBLIC', 'GRANT SELECT ON identities TO PUBLIC', 'REVOKE ALL ON identities FROM PUBLIC'],
  ])('refuses an app role that reaches identities through %s (T-62a)', async (_label, grant, revoke) => {
    await h.query(grant);
    try {
      await expect(check()).rejects.toThrow(/privileges on identities, which only the system role may reach/);
    } finally {
      await h.query(revoke);
    }
    await expect(check()).resolves.toBeUndefined();
  });

  it('refuses an extra permissive policy beside tenant_isolation, and any policy on a non-tenant table', async () => {
    await h.query('CREATE POLICY t50_open ON customers FOR SELECT USING (true)');
    await h.query('ALTER TABLE schema_migrations ENABLE ROW LEVEL SECURITY');
    await h.query('CREATE POLICY t50_open ON schema_migrations FOR SELECT USING (true)');
    try {
      await expect(check()).rejects.toThrow(/sets it on: customers, schema_migrations\./);
    } finally {
      await h.query('DROP POLICY t50_open ON customers');
      await h.query('DROP POLICY t50_open ON schema_migrations');
      await h.query('ALTER TABLE schema_migrations DISABLE ROW LEVEL SECURITY');
    }
    await expect(check()).resolves.toBeUndefined();
  });
});

describe('the configured roles', () => {
  it('differ, so the app never runs as the owner', () => {
    expect(config.database.ownerUser).toBeTruthy();
    expect(config.database.ownerUser).not.toBe(config.database.user);
  });
});

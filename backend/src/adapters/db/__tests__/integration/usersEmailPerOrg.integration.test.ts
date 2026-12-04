import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { connect, tag, type Harness } from './harness';
import { appPoolConfig } from '../../../../services/dbPools';
import {
  closeSystemPool,
  ensureIdentityForUser,
  findLoginIdentity,
  findLoginUser,
  linkUserToIdentity,
} from '../../../../services/systemDb';

/**
 * T-62c: users.email is unique per org (migration 072), the ON CONFLICT inserts name that index, and a row is
 * linked to an identity only through linkUserToIdentity. Rows are arranged as the owner; the ON CONFLICT
 * statements run as the app role, in an org, the way provisioning, setup and the seeder run them.
 */
const ORG_A = '00000000-0000-4000-8000-0000000062c1';
const ORG_B = '00000000-0000-4000-8000-0000000062c2';
const mark = tag();
const email = (name: string) => `${mark}-${name}@example.com`;

let h: Harness;
let app: Pool;

async function inOrg<T>(orgId: string, fn: (query: Pool['query']) => Promise<T>): Promise<T> {
  const client = await app.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.org_id', $1, true)`, [orgId]);
    const result = await fn(client.query.bind(client) as Pool['query']);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function user(orgId: string, address: string): Promise<string> {
  const { rows } = await h.query(
    `INSERT INTO users (org_id, email, password_hash, name) VALUES ($1, $2, 'hash', 'N') RETURNING id`,
    [orgId, address]
  );
  return String(rows[0].id);
}

beforeAll(async () => {
  h = await connect();
  app = new Pool({ ...appPoolConfig(), max: 1 });
  for (const [orgId, slug] of [[ORG_A, 'a62c'], [ORG_B, 'b62c']]) {
    await h.query(`INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [orgId, slug, `${slug}-${mark}`]);
  }
}, 30_000);

afterAll(async () => {
  await h.query('DELETE FROM users WHERE email ILIKE $1', [`${mark}-%`]);
  await h.query('DELETE FROM identities WHERE email ILIKE $1', [`${mark}-%`]);
  await h.query('DELETE FROM organizations WHERE id = ANY($1)', [[ORG_A, ORG_B]]);
  await app?.end();
  await closeSystemPool();
  await h?.close();
});

describe('users.email per org', () => {
  it('allows one address in two orgs and refuses it twice in one, in any case', async () => {
    await user(ORG_A, email('ann'));
    await user(ORG_B, email('ann'));

    await expect(user(ORG_A, email('ann').toUpperCase().replace('@EXAMPLE.COM', '@example.com'))).rejects.toThrow(/users_org_email/);
    expect((await h.query('SELECT count(*)::int AS n FROM users WHERE email = $1', [email('ann')])).rows[0].n).toBe(2);
  });

  it('keeps ON CONFLICT (org_id, lower(email)) working: DO NOTHING inside an org, an insert in the other', async () => {
    const insert = (orgId: string, address: string) =>
      inOrg(orgId, (q) =>
        q(
          `INSERT INTO users (email, password_hash, name) VALUES ($1, 'h', 'N')
           ON CONFLICT (org_id, lower(email)) DO NOTHING RETURNING id`,
          [address]
        )
      );
    await insert(ORG_A, email('bo'));

    expect((await insert(ORG_A, email('bo').replace('bo', 'BO'))).rows).toHaveLength(0);
    expect((await insert(ORG_B, email('bo'))).rows).toHaveLength(1);
  });

  it('keeps the seeder upsert working: it updates this org\'s row and never touches the other org\'s', async () => {
    const upsert = (orgId: string, name: string) =>
      inOrg(orgId, (q) =>
        q(
          `INSERT INTO users (email, password_hash, name) VALUES ($1, 'h', $2)
           ON CONFLICT (org_id, lower(email)) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
          [email('cy'), name]
        )
      );
    await upsert(ORG_A, 'first');
    await upsert(ORG_B, 'other');

    expect((await upsert(ORG_A, 'second')).rows).toHaveLength(1);
    const names = (await h.query('SELECT org_id, name FROM users WHERE email = $1 ORDER BY name', [email('cy')])).rows;
    expect(names).toEqual([
      { org_id: ORG_B, name: 'other' },
      { org_id: ORG_A, name: 'second' },
    ]);
  });

  it('does not guess an org for a token that names none when the address is in two', async () => {
    await user(ORG_A, email('di'));
    await user(ORG_B, email('di'));
    const lone = await user(ORG_A, email('ed'));

    expect(await findLoginUser(h.adapter, email('di'))).toBeNull();
    expect(await findLoginUser(h.adapter, email('ed'))).toEqual({ id: lone, orgId: ORG_A });
  });
});

describe('linking an invited row to the identity its holder proved', () => {
  it('links the row in its own org, takes the identity\'s spelling, and leaves the password alone', async () => {
    const home = await user(ORG_A, email('fay'));
    const identityId = (await ensureIdentityForUser(h.adapter, home))!;
    const invited = await user(ORG_B, email('fay').replace('fay', 'FAY'));

    expect(await linkUserToIdentity(h.adapter, ORG_B, invited, identityId)).toBe(true);

    const row = (await h.query('SELECT identity_id, email FROM users WHERE id = $1', [invited])).rows[0];
    expect(row).toEqual({ identity_id: identityId, email: email('fay') });
    expect((await findLoginIdentity(h.adapter, email('fay')))?.memberships.map((m) => m.orgId).sort()).toEqual([ORG_A, ORG_B]);
    expect((await h.query('SELECT password_hash FROM identities WHERE id = $1', [identityId])).rows[0].password_hash).toBe('hash');
  });

  it('refuses another org\'s row, a mismatched address, a linked row, and a second row in one org', async () => {
    const home = await user(ORG_A, email('gus'));
    const identityId = (await ensureIdentityForUser(h.adapter, home))!;
    const invited = await user(ORG_B, email('gus'));
    const stranger = await user(ORG_B, email('hal'));

    expect(await linkUserToIdentity(h.adapter, ORG_A, invited, identityId)).toBe(false); // wrong org
    expect(await linkUserToIdentity(h.adapter, ORG_B, stranger, identityId)).toBe(false); // other address
    expect(await linkUserToIdentity(h.adapter, ORG_A, home, identityId)).toBe(false); // already linked
    expect(await linkUserToIdentity(h.adapter, ORG_B, invited, identityId)).toBe(true);
  });
});

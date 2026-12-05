import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { connect, tag, type Harness } from './harness';
import { appPoolConfig } from '../../../../services/dbPools';
import {
  clearIdentityPasswordFailures,
  closeSystemPool,
  ensureIdentityForUser,
  findLoginIdentity,
  getIdentityAuthState,
  identityHasOtherOrgs,
  listIdentityLockouts,
  recordIdentityPasswordFailure,
  setIdentityPassword,
} from '../../../../services/systemDb';

/**
 * T-62b: sign-in on the identity, through the system path against a real Postgres. Rows are arranged as
 * the owner (which bypasses RLS and the identity_id trigger), as the migrations do; the app role's side
 * is proved by the trigger test at the end.
 */
const ORG_A = '00000000-0000-4000-8000-0000000062a1';
const ORG_B = '00000000-0000-4000-8000-0000000062b2';
const mark = tag();
const email = (name: string) => `${mark}-${name}@example.com`;

let h: Harness;
let app: Pool;

async function user(orgId: string, name: string, status = 'active'): Promise<string> {
  const { rows } = await h.query(
    `INSERT INTO users (org_id, email, password_hash, name, status) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [orgId, email(name), `hash-${name}`, name, status]
  );
  return String(rows[0].id);
}

beforeAll(async () => {
  h = await connect();
  app = new Pool({ ...appPoolConfig(), max: 1 });
  for (const [orgId, slug] of [[ORG_A, 'a62'], [ORG_B, 'b62']]) {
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

describe('identity sign-in on the system path', () => {
  it('links a row to an identity made from its credentials, and finds it by email in any case', async () => {
    const id = await user(ORG_A, 'ada');

    const identityId = await ensureIdentityForUser(h.adapter, id);
    const found = await findLoginIdentity(h.adapter, email('ADA').toUpperCase());

    expect(found).toMatchObject({ id: identityId, email: email('ada'), passwordHash: 'hash-ada', sessionVersion: 0, mustChangePassword: false });
    expect(found?.memberships).toEqual([{ orgId: ORG_A, userId: id }]);
    expect(await ensureIdentityForUser(h.adapter, id)).toBe(identityId);
    expect(await findLoginIdentity(h.adapter, email('nobody'))).toBeNull();
  });

  it('lists only active rows, and only in the orgs the identity is linked to', async () => {
    const a = await user(ORG_A, 'bea');
    const identityId = (await ensureIdentityForUser(h.adapter, a))!;
    const b = await user(ORG_B, 'bea-b');
    await h.query('UPDATE users SET identity_id = $1 WHERE id = $2', [identityId, b]);
    expect((await findLoginIdentity(h.adapter, email('bea')))?.memberships).toHaveLength(2);

    await h.query(`UPDATE users SET status = 'inactive' WHERE id = $1`, [b]);

    const found = await findLoginIdentity(h.adapter, email('bea'));
    expect(found?.memberships).toEqual([{ orgId: ORG_A, userId: a }]);
    // The off row is reported apart, only so a correct password can be told its account is not active.
    expect(found?.inactiveMemberships).toEqual([{ orgId: ORG_B, userId: b }]);
    // Org B's row is still linked, so org A's admin may not set or unlock this person's password.
    expect(await identityHasOtherOrgs(h.adapter, identityId, ORG_A)).toBe(true);
    expect(await identityHasOtherOrgs(h.adapter, identityId, ORG_B)).toBe(true);
  });

  it('counts failures on the identity, so five wrong passwords lock every org, and a lock ends the sessions', async () => {
    const a = await user(ORG_A, 'cy');
    const identityId = (await ensureIdentityForUser(h.adapter, a))!;
    const b = await user(ORG_B, 'cy-b');
    await h.query('UPDATE users SET identity_id = $1 WHERE id = $2', [identityId, b]);

    await recordIdentityPasswordFailure(h.adapter, identityId, { failedCount: 3, lockedUntil: null });
    expect(await getIdentityAuthState(h.adapter, identityId)).toEqual({ sessionVersion: 0, mustChangePassword: false });
    const until = Date.now() + 15 * 60_000;
    await recordIdentityPasswordFailure(h.adapter, identityId, { failedCount: 5, lockedUntil: until });

    const found = await findLoginIdentity(h.adapter, email('cy'));
    expect(found).toMatchObject({ passwordFailedCount: 5, sessionVersion: 1 });
    expect(Math.abs((found?.passwordLockedUntil ?? 0) - until)).toBeLessThan(1000);
    expect((await listIdentityLockouts(h.adapter, [identityId])).get(identityId)).toBeGreaterThan(Date.now());
    // The per-row counters on users are not the ones sign-in reads.
    expect((await h.query('SELECT password_failed_count FROM users WHERE id = ANY($1)', [[a, b]])).rows).toEqual([
      { password_failed_count: 0 },
      { password_failed_count: 0 },
    ]);

    await clearIdentityPasswordFailures(h.adapter, identityId);
    expect(await findLoginIdentity(h.adapter, email('cy'))).toMatchObject({ passwordFailedCount: 0, passwordLockedUntil: null, sessionVersion: 1 });
  });

  it('bumps the session version on a password change, clearing the lock and the forced change', async () => {
    const id = await user(ORG_A, 'di');
    const identityId = (await ensureIdentityForUser(h.adapter, id))!;
    await h.query('UPDATE identities SET must_change_password = true WHERE id = $1', [identityId]);
    await recordIdentityPasswordFailure(h.adapter, identityId, { failedCount: 5, lockedUntil: Date.now() + 60_000 });

    await setIdentityPassword(h.adapter, identityId, 'new-hash');

    expect(await findLoginIdentity(h.adapter, email('di'))).toMatchObject({
      passwordHash: 'new-hash', passwordFailedCount: 0, passwordLockedUntil: null, mustChangePassword: false, sessionVersion: 2,
    });
  });

  it('refuses an address another identity holds (even in another case), and takes over one nobody links to', async () => {
    const first = await user(ORG_A, 'ed');
    const identityId = (await ensureIdentityForUser(h.adapter, first))!;
    const { rows } = await h.query(
      `INSERT INTO users (org_id, email, password_hash, name) VALUES ($1, $2, 'other-hash', 'ed2') RETURNING id`,
      [ORG_B, email('ed').toUpperCase().replace('@EXAMPLE.COM', '@example.com')]
    );
    const second = String(rows[0].id);

    expect(await ensureIdentityForUser(h.adapter, second)).toBeNull();

    await h.query('DELETE FROM users WHERE id = $1', [first]);
    expect(await ensureIdentityForUser(h.adapter, second)).toBe(identityId);
    expect(await findLoginIdentity(h.adapter, email('ed'))).toMatchObject({ passwordHash: 'other-hash' });
  });

  it('is the only way a row gets linked: the app role is refused', async () => {
    const id = await user(ORG_A, 'fay');
    const identityId = (await ensureIdentityForUser(h.adapter, id))!;
    const client = await app.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.org_id', $1, true)`, [ORG_A]);
      await expect(client.query('UPDATE users SET identity_id = $1 WHERE id = $2', [identityId, id])).resolves.toBeTruthy();
      await client.query('ROLLBACK');
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.org_id', $1, true)`, [ORG_A]);
      // Re-pointing at another identity is the refused write; leaving it alone is fine.
      await expect(client.query('UPDATE users SET identity_id = gen_random_uuid() WHERE id = $1', [id])).rejects.toThrow(
        /set only through the system path/
      );
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});

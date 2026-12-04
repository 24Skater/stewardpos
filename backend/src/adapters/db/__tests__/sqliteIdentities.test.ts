import { expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';
import { SqliteIdentities } from '../sqliteIdentities';
import { DEFAULT_ORG, describeSqlite, seedUser, useFreshSqlite } from './sqliteHarness';

/**
 * Sign-in identities on SQLite (T-62b): the identity holds the password, its lockout and the session
 * version; the users row only links to it. Mirrors the Postgres identityLogin integration suite.
 */
const MIGRATION_069 = path.resolve(__dirname, '../../../../migrations/sqlite/069_identity_credentials.sql');

describeSqlite('identities on SQLite', () => {
  const h = useFreshSqlite();
  const store = () => h.adapter.identityStore();

  it('links a new user to an identity made from its credentials, and finds it by email without regard to case', async () => {
    const userId = await seedUser(h.adapter, 'ada@example.com', 'Ada');

    const identityId = store().ensureForUser(userId);
    const found = store().findLoginIdentity('ADA@example.com');

    expect(found).toMatchObject({ id: identityId, email: 'ada@example.com', mustChangePassword: false, sessionVersion: 0 });
    expect(found?.memberships).toEqual([{ orgId: DEFAULT_ORG, userId }]);
    // Idempotent: a linked row just returns its identity.
    expect(store().ensureForUser(userId)).toBe(identityId);
    expect(store().findLoginIdentity('nobody@example.com')).toBeNull();
  });

  it('lists only active rows as memberships', async () => {
    const userId = await seedUser(h.adapter, 'ada@example.com', 'Ada');
    store().ensureForUser(userId);
    await h.adapter.updateUser(userId, { status: 'inactive' });

    const found = store().findLoginIdentity('ada@example.com');
    expect(found?.memberships).toEqual([]);
    expect(found?.inactiveMemberships).toEqual([{ orgId: expect.any(String), userId }]);
  });

  it('counts failures on the identity, and a lock ends its sessions', async () => {
    const userId = await seedUser(h.adapter, 'ada@example.com', 'Ada');
    const id = store().ensureForUser(userId)!;

    store().recordPasswordFailure(id, 2, null);
    expect(store().authState(id)).toEqual({ sessionVersion: 0, mustChangePassword: false });
    store().recordPasswordFailure(id, 5, Date.now() + 60_000);

    expect(store().findLoginIdentity('ada@example.com')).toMatchObject({ passwordFailedCount: 5, sessionVersion: 1 });
    expect(store().lockouts([id]).get(id)).toBeGreaterThan(Date.now());
    // The users row is untouched: sign-in no longer reads its counters.
    expect(await h.adapter.getUserByEmail('ada@example.com')).toMatchObject({ passwordFailedCount: 0, passwordLockedUntil: null });

    store().clearPasswordFailures(id);
    expect(store().findLoginIdentity('ada@example.com')).toMatchObject({ passwordFailedCount: 0, passwordLockedUntil: null, sessionVersion: 1 });
  });

  it('bumps the session version on a new password, which also clears the lock and the forced change', async () => {
    const userId = await seedUser(h.adapter, 'ada@example.com', 'Ada');
    const id = store().ensureForUser(userId)!;
    h.db.prepare('UPDATE identities SET must_change_password = 1 WHERE id = ?').run(id);
    store().recordPasswordFailure(id, 5, Date.now() + 60_000);

    store().setPassword(id, 'new-hash');

    expect(store().findLoginIdentity('ada@example.com')).toMatchObject({
      passwordHash: 'new-hash', passwordFailedCount: 0, passwordLockedUntil: null, mustChangePassword: false, sessionVersion: 2,
    });
    expect(store().authState('missing')).toBeNull();
  });

  it('refuses an address another person already signs in with, but takes over an identity nobody links to', async () => {
    const first = await seedUser(h.adapter, 'ada@example.com', 'Ada');
    const identityId = store().ensureForUser(first)!;
    h.db.prepare("INSERT INTO users (email, password_hash, name) VALUES ('ADA@example.com', 'other-hash', 'Imposter')").run();
    const second = (h.db.prepare("SELECT id FROM users WHERE name = 'Imposter'").get() as { id: string }).id;

    expect(store().ensureForUser(second)).toBeNull();

    // Ada is deleted: her identity is orphaned and the new row takes it over with its own password.
    await h.adapter.deleteUser(first);
    expect(store().ensureForUser(second)).toBe(identityId);
    expect(store().findLoginIdentity('ada@example.com')).toMatchObject({ passwordHash: 'other-hash' });
  });
});

describeSqlite('migration 069 on SQLite', () => {
  const h = useFreshSqlite();

  it('links rows created after 067 and copies each row\'s credentials into its identity, so a changed password survives', async () => {
    const early = await seedUser(h.adapter, 'early@example.com', 'Early');
    h.adapter.identityStore().ensureForUser(early);
    // The window between T-62a and T-62b: the password changes, a lock lands, and a new user appears, all on users only.
    h.db.prepare("UPDATE users SET password_hash = 'changed', password_failed_count = 3, must_change_password = 1 WHERE id = ?").run(early);
    h.db.prepare("INSERT INTO users (email, password_hash, name) VALUES ('late@example.com', 'late-hash', 'Late')").run();

    h.db.prepare('DELETE FROM schema_migrations WHERE version = 69').run();
    h.db.exec(fs.readFileSync(MIGRATION_069, 'utf8'));

    const rows = h.db
      .prepare(
        `SELECT u.email, i.password_hash, i.password_failed_count, i.must_change_password
           FROM users u JOIN identities i ON i.id = u.identity_id ORDER BY u.email`
      )
      .all();
    expect(rows).toEqual([
      { email: 'early@example.com', password_hash: 'changed', password_failed_count: 3, must_change_password: 1 },
      { email: 'late@example.com', password_hash: 'late-hash', password_failed_count: 0, must_change_password: 0 },
    ]);
    expect(h.db.prepare('SELECT count(*) AS n FROM users WHERE identity_id IS NULL').get()).toEqual({ n: 0 });
  });
});

describeSqlite('linking an invited row to an identity on SQLite (T-62c)', () => {
  const h = useFreshSqlite();
  const store = () => h.adapter.identityStore();

  it('links an unlinked row whose address matches, takes the identity spelling, and refuses a mismatch or a linked row', async () => {
    const first = await seedUser(h.adapter, 'ada@example.com', 'Ada');
    const identityId = store().ensureForUser(first)!;
    await h.adapter.deleteUser(first);
    const invited = await seedUser(h.adapter, 'ADA@example.com', 'Ada');
    const stranger = await seedUser(h.adapter, 'bob@example.com', 'Bob');

    expect(store().linkUser(stranger, identityId)).toBe(false);
    expect(store().linkUser(invited, identityId)).toBe(true);
    expect(h.db.prepare('SELECT email, identity_id FROM users WHERE id = ?').get(invited)).toEqual({ email: 'ada@example.com', identity_id: identityId });
    expect(store().linkUser(invited, identityId)).toBe(false);
  });

  it('reports a duplicate link as refused and rethrows any other failure', () => {
    const failing = (code: string) =>
      new SqliteIdentities({
        prepare: () => ({
          run: () => {
            throw Object.assign(new Error('x'), { code });
          },
        }),
      } as never);

    expect(failing('SQLITE_CONSTRAINT_UNIQUE').linkUser('u', 'i')).toBe(false);
    expect(() => failing('SQLITE_BUSY').linkUser('u', 'i')).toThrow('x');
  });
});

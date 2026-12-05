import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';

/**
 * POST /api/auth/invite/accept (T-56). The database is a small stateful fake: one invite row, one user, and
 * the two statements the accept transaction runs, with the same single-use and expiry conditions.
 */
const ORG_A = '00000000-0000-4000-8000-0000000056a1';
const ORG_B = '00000000-0000-4000-8000-0000000056b2';
const TOKEN = 'ab'.repeat(32);
const GOOD = 'a-long-passphrase-42';

const invite = { id: 'inv-1', orgId: ORG_A, usedAt: null as Date | null, expiresAt: new Date(Date.now() + 3_600_000) };
const user = { email: 'pastor@example.com', name: 'pastor', passwordHash: 'old', mustChange: true };
const statements: string[] = [];
let spendOpen = false;
let failUsersUpdate = false;

const query = vi.fn(async (text: string, values: unknown[] = []) => {
  statements.push(text);
  if (text.includes('SET used_at = NULL')) {
    invite.usedAt = null;
    return { rows: [] };
  }
  if (text.startsWith('UPDATE user_invites')) {
    const live = invite.usedAt === null && invite.expiresAt.getTime() > Date.now() && values[0] === invite.id;
    if (live) {
      invite.usedAt = new Date();
      spendOpen = true;
    }
    return { rows: live ? [{ user_id: 'u1' }] : [] };
  }
  if (text.startsWith('SELECT u.id')) {
    const live = invite.usedAt === null && invite.expiresAt.getTime() > Date.now();
    return { rows: live ? [{ id: 'u1', email: user.email, name: user.name, identity_id: null }] : [] };
  }
  if (text.startsWith('UPDATE users')) {
    if (failUsersUpdate) throw new Error('connection lost');
    user.passwordHash = String(values[0]);
    user.mustChange = false;
  }
  // A rollback undoes the spend, as Postgres would.
  if (text === 'ROLLBACK' && spendOpen) invite.usedAt = null;
  if (text === 'COMMIT' || text === 'ROLLBACK') spendOpen = false;
  return { rows: [] };
});

vi.mock('../../../services/dbPools', () => ({
  appPoolConfig: () => ({}),
  withPool: (_cfg: unknown, fn: (pool: unknown) => unknown) => fn({ connect: async () => ({ query, release: vi.fn() }) }),
}));
const createAuditLog = vi.fn();
const adapter = { createAuditLog };
vi.mock('../../../services/database', () => ({ default: { getAdapter: () => adapter } }));
const findInviteByTokenHash = vi.fn();
const ensureIdentityForUser = vi.fn();
const setIdentityPassword = vi.fn();
const findLoginIdentity = vi.fn();
const identityHasOtherOrgs = vi.fn();
const linkUserToIdentity = vi.fn();
const recordIdentityPasswordFailure = vi.fn();
const clearIdentityPasswordFailures = vi.fn();
vi.mock('../../../services/systemDb', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/systemDb')>()),
  findInviteByTokenHash,
  ensureIdentityForUser,
  setIdentityPassword,
  findLoginIdentity,
  identityHasOtherOrgs,
  linkUserToIdentity,
  recordIdentityPasswordFailure,
  clearIdentityPasswordFailures,
  findOrgIdBySlug: async (_a: unknown, slug: string) => ({ alpha: ORG_A, bravo: ORG_B })[slug] ?? null,
}));

const { default: config } = await import('../../../config');
const { default: app } = await import('../../../app');
const { clearHostOrgCache } = await import('../../../services/platform/access');
const { hashInviteToken } = await import('../../../services/inviteToken');
const { LOCK_KEY } = await import('../../../services/orgProvisioning');

const original = { ...config.platform };
const hostA = 'alpha-stewardpos.app.platform.test';
const accept = (body: Record<string, unknown>, host = hostA) =>
  request(app).post('/api/auth/invite/accept').set('Host', host).send(body);

beforeEach(() => {
  statements.length = 0;
  query.mockClear();
  ensureIdentityForUser.mockReset().mockResolvedValue('i1');
  setIdentityPassword.mockReset().mockResolvedValue(undefined);
  findLoginIdentity.mockReset().mockResolvedValue(null);
  identityHasOtherOrgs.mockReset().mockResolvedValue(false);
  linkUserToIdentity.mockReset().mockResolvedValue(true);
  recordIdentityPasswordFailure.mockReset();
  clearIdentityPasswordFailures.mockReset();
  createAuditLog.mockReset();
  spendOpen = false;
  Object.assign(invite, { usedAt: null, expiresAt: new Date(Date.now() + 3_600_000) });
  Object.assign(user, { passwordHash: 'old', mustChange: true });
  findInviteByTokenHash.mockImplementation(async (_a: unknown, hash: string) =>
    hash === hashInviteToken(TOKEN) ? { id: invite.id, orgId: invite.orgId } : null
  );
  config.platform.rootDomain = 'platform.test';
  clearHostOrgCache();
});
afterEach(() => Object.assign(config.platform, original));

describe('POST /api/auth/invite/accept', () => {
  it('sets the password once and ends any forced change', async () => {
    const response = await accept({ token: TOKEN, password: GOOD });

    expect(response.status).toBe(200);
    expect(user.passwordHash).toMatch(/^\$2[aby]\$/);
    expect(user.mustChange).toBe(false);
    expect(JSON.stringify(response.body)).not.toContain(GOOD);
  });

  it('puts the password on the identity too, which is what sign-in reads', async () => {
    await accept({ token: TOKEN, password: GOOD });

    expect(ensureIdentityForUser).toHaveBeenCalledWith(adapter, 'u1');
    expect(setIdentityPassword).toHaveBeenCalledWith(adapter, 'i1', user.passwordHash);
  });

  it('takes the provisioning advisory lock before it spends the invite', async () => {
    await accept({ token: TOKEN, password: GOOD });

    const texts = query.mock.calls.map((c) => c[0]);
    const lock = query.mock.calls.find((c) => c[0].startsWith('SELECT pg_advisory_xact_lock'))!;
    expect(lock[1]).toEqual([LOCK_KEY]);
    expect(texts.findIndex((t) => t.startsWith('SELECT pg_advisory_xact_lock'))).toBeLessThan(
      texts.findIndex((t) => t.startsWith('UPDATE user_invites'))
    );
  });

  it('does not hash the password while it holds the lock', async () => {
    await accept({ token: 'ab'.repeat(32), password: 'short' });

    expect(query.mock.calls.some((c) => c[0].startsWith('SELECT pg_advisory_xact_lock'))).toBe(false);
  });

  it('clears the lockout counters with the new password', async () => {
    await accept({ token: TOKEN, password: GOOD });

    const update = query.mock.calls.find((c) => c[0].startsWith('UPDATE users'))!;
    expect(update[0]).toContain('password_failed_count = 0');
    expect(update[0]).toContain('password_locked_until = NULL');
  });

  it('refuses a token used twice', async () => {
    await accept({ token: TOKEN, password: GOOD });
    const hashAfterFirst = user.passwordHash;

    const second = await accept({ token: TOKEN, password: 'another-long-passphrase-9' });

    expect(second.status).toBe(400);
    expect(user.passwordHash).toBe(hashAfterFirst);
  });

  it('of two concurrent accepts lets exactly one through', async () => {
    const results = await Promise.all([
      accept({ token: TOKEN, password: GOOD }),
      accept({ token: TOKEN, password: 'another-long-passphrase-9' }),
    ]);

    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
  });

  it('refuses an expired token', async () => {
    invite.expiresAt = new Date(Date.now() - 1000);

    const response = await accept({ token: TOKEN, password: GOOD });

    expect(response.status).toBe(400);
    expect(user.passwordHash).toBe('old');
  });

  it('refuses a token nobody issued, and a malformed one, without a lookup', async () => {
    expect((await accept({ token: 'cd'.repeat(32), password: GOOD })).status).toBe(400);
    findInviteByTokenHash.mockClear();
    expect((await accept({ token: 'short', password: GOOD })).status).toBe(400);
    expect(findInviteByTokenHash).not.toHaveBeenCalled();
  });

  it('refuses another org\'s host, and a host that is no tenant at all', async () => {
    expect((await accept({ token: TOKEN, password: GOOD }, 'bravo-stewardpos.app.platform.test')).status).toBe(401);
    expect((await accept({ token: TOKEN, password: GOOD }, 'localhost')).status).toBe(401);
    expect(invite.usedAt).toBeNull();
    expect(user.passwordHash).toBe('old');
  });

  it('applies the password policy, and leaves the invite usable for another try', async () => {
    const weak = await accept({ token: TOKEN, password: 'short' });

    expect(weak.status).toBe(400);
    expect(weak.body.error?.message ?? weak.body.message ?? JSON.stringify(weak.body)).toMatch(/at least 12/);
    expect(invite.usedAt).toBeNull();
    expect((await accept({ token: TOKEN, password: GOOD })).status).toBe(200);
  });
});

describe('rate limiting', () => {
  it('rolls back the spend when setting the password fails, so the invite still works', async () => {
    failUsersUpdate = true;
    let response;
    try {
      response = await accept({ token: TOKEN, password: GOOD });
    } finally {
      failUsersUpdate = false;
    }

    expect(response.status).toBe(500);
    expect(statements).toContain('ROLLBACK');
    expect(invite.usedAt).toBeNull();
    expect(user.passwordHash).toBe('old');
  });

  it('throttles repeated failures like the other auth routes', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await accept({ token: 'cd'.repeat(32), password: GOOD })).status);

    expect(statuses.at(-1)).toBe(429);
  });
});

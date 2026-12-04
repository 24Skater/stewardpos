import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';

/**
 * POST /api/auth/invite/accept for an address that already has an identity (T-62c); split from inviteAccept.test.ts, whose limiter budget is spent. The database is a small stateful fake: one invite row, one user, and
 * the two statements the accept transaction runs, with the same single-use and expiry conditions.
 */
const ORG_A = '00000000-0000-4000-8000-0000000056a1';
const ORG_B = '00000000-0000-4000-8000-0000000056b2';
const TOKEN = 'ab'.repeat(32);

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

const EXISTING = 'my-existing-passphrase-7';
const identity = async (over: Record<string, unknown> = {}) => ({
  id: 'ident-1',
  email: user.email,
  passwordHash: await bcrypt.hash(EXISTING, 4),
  passwordFailedCount: 0,
  passwordLockedUntil: null,
  mustChangePassword: false,
  sessionVersion: 0,
  memberships: [{ orgId: ORG_B, userId: 'other' }],
  inactiveMemberships: [],
  ...over,
});

describe('POST /api/auth/invite/accept for an address that already has an identity', () => {
  it('links the row when the person signs in with their existing password, and changes no password', async () => {
    findLoginIdentity.mockResolvedValue(await identity());

    const response = await accept({ token: TOKEN, password: EXISTING });

    expect(response.status).toBe(200);
    expect(response.body.message).toMatch(/existing password/);
    expect(linkUserToIdentity).toHaveBeenCalledWith(adapter, ORG_A, 'u1', 'ident-1');
    expect(setIdentityPassword).not.toHaveBeenCalled();
    expect(ensureIdentityForUser).not.toHaveBeenCalled();
    expect(user.passwordHash).toBe('old');
    expect(clearIdentityPasswordFailures).toHaveBeenCalledWith(adapter, 'ident-1');
    expect(createAuditLog).toHaveBeenCalledWith(expect.objectContaining({ entityId: 'u1', after: expect.objectContaining({ identity: 'linked existing identity' }) }));
  });

  it('does not link on a wrong password, counts it against the identity and keeps the invite usable', async () => {
    findLoginIdentity.mockResolvedValue(await identity({ passwordFailedCount: 2 }));

    const response = await accept({ token: TOKEN, password: 'not-the-right-one-1' });

    expect(response.status).toBe(400);
    expect(linkUserToIdentity).not.toHaveBeenCalled();
    expect(recordIdentityPasswordFailure).toHaveBeenCalledWith(adapter, 'ident-1', { failedCount: 3, lockedUntil: null });
    expect(invite.usedAt).toBeNull();
  });

  it('refuses a locked identity even with the right password, and says how long', async () => {
    findLoginIdentity.mockResolvedValue(await identity({ passwordLockedUntil: Date.now() + 5 * 60_000 }));

    const response = await accept({ token: TOKEN, password: EXISTING });

    expect(response.status).toBe(400);
    expect(JSON.stringify(response.body)).toMatch(/Try again in/);
    expect(linkUserToIdentity).not.toHaveBeenCalled();
    expect(invite.usedAt).toBeNull();
  });

  it('gives the invite back when the link is refused', async () => {
    findLoginIdentity.mockResolvedValue(await identity());
    linkUserToIdentity.mockResolvedValue(false);

    const response = await accept({ token: TOKEN, password: EXISTING });

    expect(response.status).toBe(400);
    expect(invite.usedAt).toBeNull();
  });

  it('gives the invite back and fails when linking throws', async () => {
    findLoginIdentity.mockResolvedValue(await identity());
    linkUserToIdentity.mockRejectedValue(new Error('connection lost'));

    expect((await accept({ token: TOKEN, password: EXISTING })).status).toBe(500);
    expect(invite.usedAt).toBeNull();
  });

  it('checks the password only on a live invite, so an expired link cannot be used to guess', async () => {
    findLoginIdentity.mockResolvedValue(await identity());
    invite.expiresAt = new Date(Date.now() - 1000);

    expect((await accept({ token: TOKEN, password: 'not-the-right-one-1' })).status).toBe(400);
    expect(recordIdentityPasswordFailure).not.toHaveBeenCalled();
  });
});

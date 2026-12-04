import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * acceptInvite's T-62b step: after the invite is spent, the password moves onto the identity. If that
 * fails, the invite is given back (used_at cleared) so the person can try the link again.
 */
const ORG = '00000000-0000-0000-0000-000000000001';
const queries: string[] = [];
let linkedIdentity: string | null = null;
let spendMatches = true;
const client = {
  query: vi.fn(async (text: string) => {
    queries.push(text);
    if (text.includes('FROM user_invites i JOIN users')) return { rows: [{ id: 'u9', email: 'new@example.com', name: 'New Person', identity_id: linkedIdentity }] };
    if (text.includes('SET used_at = NOW()')) return { rows: spendMatches ? [{ user_id: 'u9' }] : [] };
    return { rows: [] };
  }),
  release: vi.fn(),
};

vi.mock('../dbPools', () => ({
  appPoolConfig: () => ({}),
  withPool: (_config: unknown, fn: (pool: { connect: () => Promise<typeof client> }) => Promise<unknown>) =>
    fn({ connect: async () => client }),
}));
const ensureIdentityForUser = vi.fn();
const setIdentityPassword = vi.fn();
const findLoginIdentity = vi.fn();
const identityHasOtherOrgs = vi.fn();
const linkUserToIdentity = vi.fn();
vi.mock('../systemDb', () => ({
  ensureIdentityForUser,
  setIdentityPassword,
  findLoginIdentity,
  identityHasOtherOrgs,
  linkUserToIdentity,
  recordIdentityPasswordFailure: vi.fn(),
  clearIdentityPasswordFailures: vi.fn(),
}));
vi.mock('../database', () => ({ default: { getAdapter: () => ({}) } }));

const { acceptInvite } = await import('../inviteAccept');

beforeEach(() => {
  queries.length = 0;
  linkedIdentity = null;
  spendMatches = true;
  vi.clearAllMocks();
  findLoginIdentity.mockResolvedValue(null);
  identityHasOtherOrgs.mockResolvedValue(false);
});

describe('acceptInvite and the identity', () => {
  it('moves the new password onto the linked identity', async () => {
    ensureIdentityForUser.mockResolvedValue('identity-9');

    expect(await acceptInvite(ORG, 'inv1', 'a-long-enough-passphrase-42')).toEqual({ ok: true, userId: 'u9', identity: 'new' });
    expect(setIdentityPassword).toHaveBeenCalledWith(expect.anything(), 'identity-9', expect.stringMatching(/^\$2[aby]\$/));
    expect(queries.some((q) => q.includes('SET used_at = NULL'))).toBe(false);
  });

  it('gives the invite back when the address belongs to another identity', async () => {
    ensureIdentityForUser.mockResolvedValue(null);

    await expect(acceptInvite(ORG, 'inv1', 'a-long-enough-passphrase-42')).rejects.toThrow(/another sign-in identity/);
    expect(setIdentityPassword).not.toHaveBeenCalled();
    expect(queries.some((q) => q.includes('SET used_at = NULL'))).toBe(true);
  });

  it('refuses to reset the password of an owner whose identity also works in another org', async () => {
    linkedIdentity = 'identity-9';
    identityHasOtherOrgs.mockResolvedValue(true);

    const result = await acceptInvite(ORG, 'inv1', 'a-long-enough-passphrase-42');

    expect(result).toMatchObject({ ok: false, reason: 'invalid_invite' });
    expect(setIdentityPassword).not.toHaveBeenCalled();
    expect(queries.some((q) => q.includes('SET used_at = NOW()'))).toBe(false);
  });

  it('still resets a reissued owner invite whose identity works nowhere else', async () => {
    linkedIdentity = 'identity-9';
    ensureIdentityForUser.mockResolvedValue('identity-9');

    expect(await acceptInvite(ORG, 'inv1', 'a-long-enough-passphrase-42')).toMatchObject({ ok: true, identity: 'new' });
    expect(setIdentityPassword).toHaveBeenCalled();
  });

  it('answers invalid when the invite is spent between the read and the spend', async () => {
    spendMatches = false;

    expect(await acceptInvite(ORG, 'inv1', 'a-long-enough-passphrase-42')).toMatchObject({ ok: false, reason: 'invalid_invite' });
    expect(setIdentityPassword).not.toHaveBeenCalled();
  });
});

describe('acceptInvite for an address with an identity', () => {
  const identity = { id: 'ident-1', email: 'new@example.com', passwordHash: '', passwordFailedCount: 0, passwordLockedUntil: null, mustChangePassword: false, sessionVersion: 0, memberships: [], inactiveMemberships: [] };

  it('answers invalid when the invite is spent between the password check and the spend', async () => {
    const bcrypt = (await import('bcryptjs')).default;
    findLoginIdentity.mockResolvedValue({ ...identity, passwordHash: await bcrypt.hash('my-existing-passphrase-7', 4) });
    spendMatches = false;

    expect(await acceptInvite(ORG, 'inv1', 'my-existing-passphrase-7')).toMatchObject({ ok: false, reason: 'invalid_invite' });
    expect(linkUserToIdentity).not.toHaveBeenCalled();
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * acceptInvite's T-62b step: after the invite is spent, the password moves onto the identity. If that
 * fails, the invite is given back (used_at cleared) so the person can try the link again.
 */
const ORG = '00000000-0000-0000-0000-000000000001';
const queries: string[] = [];
const client = {
  query: vi.fn(async (text: string) => {
    queries.push(text);
    if (text.includes('FROM user_invites i JOIN users')) return { rows: [{ email: 'new@example.com', name: 'New Person' }] };
    if (text.includes('SET used_at = NOW()')) return { rows: [{ user_id: 'u9' }] };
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
vi.mock('../systemDb', () => ({ ensureIdentityForUser, setIdentityPassword }));
vi.mock('../database', () => ({ default: { getAdapter: () => ({}) } }));

const { acceptInvite } = await import('../inviteAccept');

beforeEach(() => {
  queries.length = 0;
  vi.clearAllMocks();
});

describe('acceptInvite and the identity', () => {
  it('moves the new password onto the linked identity', async () => {
    ensureIdentityForUser.mockResolvedValue('identity-9');

    expect(await acceptInvite(ORG, 'inv1', 'a-long-enough-passphrase-42')).toEqual({ ok: true });
    expect(setIdentityPassword).toHaveBeenCalledWith(expect.anything(), 'identity-9', expect.stringMatching(/^\$2[aby]\$/));
    expect(queries.some((q) => q.includes('SET used_at = NULL'))).toBe(false);
  });

  it('gives the invite back when the address belongs to another identity', async () => {
    ensureIdentityForUser.mockResolvedValue(null);

    await expect(acceptInvite(ORG, 'inv1', 'a-long-enough-passphrase-42')).rejects.toThrow(/another sign-in identity/);
    expect(setIdentityPassword).not.toHaveBeenCalled();
    expect(queries.some((q) => q.includes('SET used_at = NULL'))).toBe(true);
  });
});

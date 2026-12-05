import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Inviting a person to a hosted org (T-62c): one live invite per user, the link mailed to the address and
 * returned to nobody, and a failed mail reported rather than thrown.
 */
const ORG = '00000000-0000-4000-8000-0000000062c1';
const calls: { text: string; values: unknown[] }[] = [];
let orgRow: Record<string, unknown> | undefined = { name: 'Grace Church', slug: 'grace' };
let failAt: string | null = null;

const query = vi.fn(async (text: string, values: unknown[] = []) => {
  calls.push({ text, values });
  if (failAt && text.startsWith(failAt)) throw new Error('db down');
  if (text.startsWith('SELECT name, slug')) return { rows: orgRow ? [orgRow] : [] };
  if (text.startsWith('DELETE FROM user_invites')) return { rows: [] };
  return { rows: [] };
});
const release = vi.fn();
vi.mock('../dbPools', () => ({
  appPoolConfig: () => ({}),
  withPool: (_cfg: unknown, fn: (pool: unknown) => unknown) => fn({ connect: async () => ({ query, release }) }),
}));
const sendEmail = vi.fn();
vi.mock('../email', () => ({ sendEmail }));
const warn = vi.fn();
vi.mock('../../utils/logger', () => ({ default: { warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const { default: config } = await import('../../config');
const { inviteUser, issueInvite, mailInvite } = await import('../userInvites');
const { hashInviteToken } = await import('../inviteToken');

const original = { ...config.platform };
beforeEach(() => {
  calls.length = 0;
  orgRow = { name: 'Grace Church', slug: 'grace' };
  failAt = null;
  sendEmail.mockReset().mockResolvedValue({ status: 'sent', detail: 'ok' });
  warn.mockReset();
  config.platform.rootDomain = 'platform.test';
});
afterEach(() => Object.assign(config.platform, original));

describe('inviteUser', () => {
  it('stores only the token hash, mails the link on the org host, and reports the send', async () => {
    expect(await inviteUser(ORG, 'u9', 'new@example.com')).toBe(true);

    const mail = sendEmail.mock.calls[0][0];
    const token = /#token=([0-9a-f]{64})/.exec(mail.text)![1];
    expect(mail.text).toContain('https://grace-stewardpos.app.platform.test/accept-invite#token=');
    expect(mail).toMatchObject({ to: 'new@example.com', purpose: 'platform', sensitive: true });
    expect(calls.find((c) => c.text.startsWith('INSERT INTO user_invites'))!.values[1]).toBe(hashInviteToken(token));
    expect(JSON.stringify(calls)).not.toContain(token);
    expect(calls.some((c) => c.text.startsWith('SELECT set_config') || c.text.includes("set_config('app.org_id'"))).toBe(true);
    expect(release).toHaveBeenCalled();
  });

  it('reports a mail that did not go out, without the address or link in the log', async () => {
    sendEmail.mockResolvedValue({ status: 'failed', detail: 'smtp down' });

    expect(await inviteUser(ORG, 'u9', 'new@example.com')).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.not.stringContaining('new@example.com'));
  });

  it('treats a mail transport that throws as not sent', async () => {
    sendEmail.mockRejectedValue(new Error('boom'));

    expect(await inviteUser(ORG, 'u9', 'new@example.com')).toBe(false);
  });

  it('rolls back and rethrows when the invite cannot be stored', async () => {
    failAt = 'INSERT INTO user_invites';

    await expect(inviteUser(ORG, 'u9', 'new@example.com')).rejects.toThrow('db down');
    expect(calls.map((c) => c.text)).toContain('ROLLBACK');
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('fails when the org row is not visible', async () => {
    orgRow = undefined;

    await expect(inviteUser(ORG, 'u9', 'new@example.com')).rejects.toThrow(/not found/);
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

describe('issueInvite', () => {
  it('issues nothing when a replacement was required and there was no live invite to replace', async () => {
    expect(await issueInvite({ query }, 'u9', 'a'.repeat(64), true)).toBe(false);
    expect(calls.some((c) => c.text.startsWith('INSERT INTO user_invites'))).toBe(false);
  });

  it('replaces any live invite otherwise', async () => {
    expect(await mailInvite(ORG, 'a@example.com', 'https://x.test/accept-invite#token=t', 'Org')).toBe(true);
    const before = calls.length;
    expect(await issueInvite({ query }, 'u9', 'a'.repeat(64))).toBe(true);
    // The earlier unused invite is deleted first, so only the newest link can be accepted (resend relies on this).
    const texts = calls.slice(before).map((c) => c.text);
    expect(texts[0]).toMatch(/^DELETE FROM user_invites WHERE user_id = \$1 AND used_at IS NULL/);
    expect(texts[1]).toMatch(/^INSERT INTO user_invites/);
  });
});

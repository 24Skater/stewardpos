import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * T-56: provisioning issues a one-time invite link instead of mailing a password. The database is a fake
 * client that records statements; `users` and `user_invites` answers are set per test.
 */
const ORG = '00000000-0000-4000-8000-0000000056c3';
const calls: { text: string; values: unknown[] }[] = [];
let users: Record<string, unknown>[] = [];
let invites: Record<string, unknown>[] = [];
let userInsertConflicts = false;

const query = vi.fn(async (text: string, values: unknown[] = []) => {
  calls.push({ text, values });
  if (text.startsWith('INSERT INTO organizations')) return { rows: [{ id: ORG }] };
  if (text === 'SELECT id, email, must_change_password FROM users') return { rows: users };
  if (text.startsWith('SELECT used_at FROM user_invites')) return { rows: invites };
  if (text.startsWith('INSERT INTO users')) return { rows: userInsertConflicts ? [] : [{ id: 'u1' }] };
  return { rows: [] };
});
vi.mock('../dbPools', () => ({
  appPoolConfig: () => ({}),
  withPool: (_cfg: unknown, fn: (pool: unknown) => unknown) => fn({ connect: async () => ({ query, release: vi.fn() }) }),
}));
const sendEmail = vi.fn();
vi.mock('../email', () => ({ sendEmail }));
const warn = vi.fn();
vi.mock('../../utils/logger', () => ({ default: { warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const { default: config } = await import('../../config');
const { provisionOrg } = await import('../orgProvisioning');
const { hashInviteToken } = await import('../inviteToken');

const original = { ...config.platform };
const request = { orgId: ORG, slug: 'Grace', organizationName: 'Grace Church', ownerEmail: 'Pastor@Example.com' };
const tokenOf = (url: string) => /#token=([0-9a-f]{64})$/.exec(url)![1];
const inviteInsert = () => calls.find((c) => c.text.startsWith('INSERT INTO user_invites'))!;

beforeEach(() => {
  calls.length = 0;
  users = [];
  invites = [];
  userInsertConflicts = false;
  sendEmail.mockReset().mockResolvedValue({ status: 'sent', detail: 'ok' });
  warn.mockReset();
  config.platform.rootDomain = 'platform.test';
});
afterEach(() => Object.assign(config.platform, original));

describe('provisionOrg owner invite', () => {
  it('returns a link on the org\'s own host and stores only its hash, with a 72 hour expiry', async () => {
    const result = await provisionOrg(request);

    expect(result.ok && result.created).toBe(true);
    const url = result.ok ? result.inviteUrl! : '';
    expect(url).toMatch(/^https:\/\/grace-stewardpos\.app\.platform\.test\/accept-invite#token=[0-9a-f]{64}$/);
    const [userId, storedHash, expiresAt] = inviteInsert().values as [string, string, Date];
    expect(userId).toBe('u1');
    expect(storedHash).toBe(hashInviteToken(tokenOf(url)));
    expect(JSON.stringify(calls)).not.toContain(tokenOf(url));
    expect(expiresAt.getTime() - Date.now()).toBeGreaterThan(71.9 * 3_600_000);
    expect(expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(72 * 3_600_000);
  });

  it('no longer flags the account for a forced password change', async () => {
    await provisionOrg(request);

    const insert = calls.find((c) => c.text.startsWith('INSERT INTO users'))!;
    expect(insert.text).not.toContain('must_change_password');
  });

  it('mails the link through the platform transport, never a password', async () => {
    const result = await provisionOrg(request);

    const mail = sendEmail.mock.calls[0][0];
    expect(mail).toMatchObject({ to: 'pastor@example.com', purpose: 'platform', sensitive: true });
    expect(mail.text).toContain(result.ok ? result.inviteUrl : 'x');
    expect(mail.text.toLowerCase()).not.toContain('password:');
    // The unusable placeholder the account is created with is a bcrypt hash that appears nowhere in the mail.
    const placeholder = String(calls.find((c) => c.text.startsWith('INSERT INTO users'))!.values[1]);
    expect(mail.text).not.toContain(placeholder);
  });

  it.each([
    ['a send that reports failure', () => sendEmail.mockResolvedValue({ status: 'failed', detail: 'smtp down' })],
    ['a send that throws', () => sendEmail.mockRejectedValue(new Error('boom'))],
  ])('still succeeds with the link after %s', async (_name, arrange) => {
    arrange();

    const result = await provisionOrg(request);

    expect(result).toMatchObject({ ok: true, created: true, inviteUrl: expect.stringContaining('#token=') });
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain('#token=');
    expect(logged).not.toContain('example.com');
  });

  it('replaces an unused token on a replay, so the first link stops working', async () => {
    users = [{ id: 'u1', email: 'pastor@example.com', must_change_password: false }];
    invites = [{ used_at: null }];

    const result = await provisionOrg(request);

    const removed = calls.findIndex((c) => c.text.startsWith('DELETE FROM user_invites'));
    expect(removed).toBeGreaterThan(-1);
    expect(removed).toBeLessThan(calls.indexOf(inviteInsert()));
    expect(result.ok && result.inviteUrl).toBeTruthy();
  });

  it('re-invites an owner provisioned with a temporary password who never changed it', async () => {
    users = [{ id: 'u1', email: 'pastor@example.com', must_change_password: true }];

    const result = await provisionOrg(request);

    expect(result.ok && result.inviteUrl).toBeTruthy();
    expect(inviteInsert()).toBeDefined();
  });

  it.each([
    ['accepted their invite', [{ used_at: new Date() }], false],
    ['set a password before invites existed', [], false],
  ])('leaves an owner who has %s alone', async (_name, rows, forced) => {
    users = [{ id: 'u1', email: 'pastor@example.com', must_change_password: forced }];
    invites = rows;

    const result = await provisionOrg(request);

    expect(result).toEqual({ ok: true, created: true });
    expect(sendEmail).not.toHaveBeenCalled();
    expect(calls.some((c) => c.text.startsWith('INSERT INTO user_invites'))).toBe(false);
  });

  it('leaves an org with other users, or another owner, alone', async () => {
    users = [{ id: 'u1', email: 'someone-else@example.com', must_change_password: true }];

    expect(await provisionOrg(request)).toEqual({ ok: true, created: true });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('keeps an owner email used in another org a 409', async () => {
    userInsertConflicts = true;

    expect(await provisionOrg(request)).toEqual({ ok: false, status: 409, error: 'owner_email_taken' });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('issues no invite when the console names no owner', async () => {
    expect(await provisionOrg({ ...request, ownerEmail: undefined })).toEqual({ ok: true, created: true });
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

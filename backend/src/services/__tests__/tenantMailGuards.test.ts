import { describe, it, expect, vi, beforeEach } from 'vitest';

const sendMail = vi.fn();
vi.mock('nodemailer', () => ({
  default: { createTransport: () => ({ sendMail }) },
  createTransport: () => ({ sendMail }),
}));
const getSettings = vi.fn();
vi.mock('../database', () => ({
  default: { getAdapter: () => ({ getSettings, createMessageLog: vi.fn().mockResolvedValue(undefined) }) },
}));
vi.mock('../platform/domain', () => ({ isHosted: () => true }));
vi.mock('../platform/addons', () => ({ hasAddon: vi.fn().mockResolvedValue(false) }));

const { sendEmail, resetEmailTransport } = await import('../email');
const { sendViaMailgun } = await import('../emailTransports');
const { displayName } = await import('../tenantMail');
const { encryptCredentials } = await import('../credentialCrypto');
const { runWithOrg } = await import('../orgContext');
const { resetPlatformClient } = await import('../platform/entitlements');
const { PlatformClient } = await import('../platform/client');
const { hasAddon: realHasAddon } = await vi.importActual<typeof import('../platform/addons')>('../platform/addons');

const ORG = '11111111-1111-1111-1111-111111111111';
const MSG = { to: 'buyer@example.com', subject: 'Hi', text: 'Hi' };

beforeEach(() => {
  vi.clearAllMocks();
  resetEmailTransport();
  sendMail.mockResolvedValue({ messageId: 'm1' });
});

describe('hosted own SMTP host guard', () => {
  const sendVia = (host: string) => {
    getSettings.mockResolvedValue({
      storeEmail: 'office@shop.test',
      providers: { email: { provider: 'smtp', credentials: encryptCredentials({ host, from: 'shop@shop.test' }) } },
    });
    return runWithOrg(ORG, () => sendEmail(MSG));
  };

  it.each(['127.0.0.1', '10.1.2.3', '192.168.0.9', '172.16.5.5', '169.254.169.254', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', 'localhost'])(
    'refuses %s',
    async (host) => {
      const r = await sendVia(host);
      expect(r.status).toBe('failed');
      expect(r.detail).toMatch(/not allowed/);
      expect(sendMail).not.toHaveBeenCalled();
    }
  );

  it('allows a public address, and sets Reply-To like every own provider', async () => {
    expect((await sendVia('93.184.216.34')).status).toBe('sent');
    expect(sendMail.mock.calls[0][0]).toMatchObject({ replyTo: 'office@shop.test' });
  });
});

describe('generic connection failure detail', () => {
  it('keeps the raw error out of publicDetail', async () => {
    sendMail.mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.5:25 220 internal-banner'));
    getSettings.mockResolvedValue({
      providers: { email: { provider: 'smtp', credentials: encryptCredentials({ host: '93.184.216.34', from: 'a@shop.test' }) } },
    });
    const r = await runWithOrg(ORG, () => sendEmail(MSG));
    expect(r.status).toBe('failed');
    expect(r.publicDetail).toBe('The mail server could not be reached or refused the message');
    expect(r.publicDetail).not.toMatch(/10\.0\.0\.5|banner/);
  });
});

describe('displayName', () => {
  it('strips quotes, angle brackets and CRLF', () => {
    expect(displayName('Grace "Church"\r\nBcc: x@y <z>')).toBe('Grace ChurchBcc: x@y z');
  });
});

describe('Mailgun region', () => {
  it('uses the EU host for region eu', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => '', json: async () => ({ id: 'g' }) });
    vi.stubGlobal('fetch', fetchMock);
    await sendViaMailgun({ from: 'a@b.test', apiKey: 'k', domain: 'mg.b.test', region: 'eu' }, MSG);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.eu.mailgun.net/v3/mg.b.test/messages');
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    vi.unstubAllGlobals();
  });
});

describe('add-on reads fail closed', () => {
  const client = (entitlement: unknown, fail = false, outcome = 'fresh', fetchedAt = Date.now()) =>
    Object.assign(new PlatformClient({ consoleUrl: 'https://console.test', serviceToken: 'stw_svc_pos_x' }), {
      getEntry: async () => {
        if (fail) throw new Error('down');
        return { entry: { entitlements: { pos: entitlement }, fetchedAt }, outcome };
      },
    });

  it('getAddons is empty when the console refused, and follows the outage rule when it is unreachable', async () => {
    const active = { state: 'ACTIVE', expiresAt: null, addons: ['email'] };
    expect(await client(active, false, 'refused').getAddons('o', 'pos')).toEqual([]);
    expect(await client(active, false, 'offline').getAddons('o', 'pos')).toEqual(['email']);
    const longAgo = Date.now() - 400 * 24 * 60 * 60 * 1000;
    expect(await client(active, false, 'offline', longAgo).getAddons('o', 'pos')).toEqual([]);
  });

  it('getAddons is empty for a non-writable state, a missing field, or a non-array', async () => {
    expect(await client({ state: 'READ_ONLY', addons: ['email'] }).getAddons('o', 'pos')).toEqual([]);
    expect(await client({ state: 'REVOKED', addons: ['email'] }).getAddons('o', 'pos')).toEqual([]);
    expect(await client({ state: 'ACTIVE' }).getAddons('o', 'pos')).toEqual([]);
    expect(await client({ state: 'ACTIVE', addons: 'email' }).getAddons('o', 'pos')).toEqual([]);
    expect(await client(undefined).getAddons('o', 'pos')).toEqual([]);
  });

  it('getAddons returns string addons for a writable state', async () => {
    expect(await client({ state: 'GRACE', addons: ['email', 5, 'sms'] }).getAddons('o', 'pos')).toEqual(['email', 'sms']);
  });

  it('getAddons throws when nothing is cached and the console is down, and hasAddon turns that into false', async () => {
    await expect(client(undefined, true).getAddons('o', 'pos')).rejects.toThrow();
    resetPlatformClient({
      getAddons: async () => {
        throw new Error('down');
      },
    } as never);
    expect(await realHasAddon(ORG, 'email')).toBe(false);
    resetPlatformClient(null);
    expect(await realHasAddon(ORG, 'email')).toBe(false);
  });
});

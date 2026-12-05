import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const sendMail = vi.fn();
vi.mock('nodemailer', () => ({
  default: { createTransport: () => ({ sendMail }) },
  createTransport: () => ({ sendMail }),
}));

const getSettings = vi.fn();
const createMessageLog = vi.fn();
const countPlatformMessagesSince = vi.fn();
const getSmsConsent = vi.fn();
vi.mock('../database', () => ({
  default: { getAdapter: () => ({ getSettings, createMessageLog, countPlatformMessagesSince, getSmsConsent }) },
}));

let hosted = true;
vi.mock('../platform/domain', () => ({ isHosted: () => hosted }));
const hasAddon = vi.fn();
vi.mock('../platform/addons', () => ({ hasAddon }));

const smsSend = vi.fn();
vi.mock('../../sms/SmsAdapterFactory', async () => {
  const { SmsNotConfiguredError } = await import('../../sms/SmsPort');
  return {
    createSmsAdapter: ({ provider, credentials }: { provider: string; credentials: Record<string, unknown> }) => {
      if (provider === 'off') throw new SmsNotConfiguredError('SMS is off');
      return { send: (to: string, body: string) => smsSend(provider, credentials, to, body) };
    },
  };
});

const { default: config } = await import('../../config');
const { sendEmail, resetEmailTransport } = await import('../email');
const { sendSms } = await import('../sms');
const { encryptCredentials } = await import('../credentialCrypto');
const { runWithOrg } = await import('../orgContext');

const ORG = '11111111-1111-1111-1111-111111111111';
const MSG = { to: 'buyer@example.com', subject: 'Invoice', text: 'Hi', template: 'invoice' };
const original = { ...config.email };
const fetchMock = vi.fn();

const org = (providers: Record<string, unknown> | null, extra: Record<string, unknown> = {}) =>
  getSettings.mockResolvedValue({ storeName: 'Grace Church', storeEmail: 'office@grace.test', providers, ...extra });
const send = (m = MSG) => runWithOrg(ORG, () => sendEmail(m));

beforeEach(() => {
  vi.clearAllMocks();
  hosted = true;
  resetEmailTransport();
  sendMail.mockResolvedValue({ messageId: 'm1' });
  createMessageLog.mockResolvedValue(undefined);
  countPlatformMessagesSince.mockResolvedValue(0);
  hasAddon.mockResolvedValue(false);
  getSmsConsent.mockResolvedValue('opted_in');
  smsSend.mockResolvedValue({ messageId: 's1' });
  fetchMock.mockResolvedValue({ ok: true, status: 202, headers: new Headers({ 'x-message-id': 'sg1' }), text: async () => '', json: async () => ({}) });
  vi.stubGlobal('fetch', fetchMock);
  config.email.adapter = 'smtp';
  config.email.smtp = { host: 'platform-smtp.test', port: 587, secure: false };
  config.email.from = 'noreply@platform.test';
  config.email.platformDailyCap = 2;
});

afterEach(() => {
  Object.assign(config.email, original);
  vi.unstubAllGlobals();
});

describe('hosted email, tenant purpose', () => {
  it('fails with the not-set-up message and calls no transport when nothing is chosen and there is no add-on', async () => {
    org(null);
    const r = await send();
    expect(r).toEqual({ status: 'failed', detail: 'Email is not set up for this organization' });
    expect(sendMail).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never routes through the platform when the org chose neither, even with the add-on', async () => {
    org({ email: { provider: 'off' } });
    hasAddon.mockResolvedValue(true);
    expect((await send()).status).toBe('failed');
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('refuses platform mode when the add-on is not active', async () => {
    org({ email: { provider: 'platform' } });
    const r = await send();
    expect(r.status).toBe('failed');
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('sends through the platform with the org display name and Reply-To, and the cap refuses the next send', async () => {
    org({ email: { provider: 'platform' } });
    hasAddon.mockResolvedValue(true);
    expect((await send()).status).toBe('sent');
    expect(sendMail.mock.calls[0][0]).toMatchObject({ from: '"Grace Church" <noreply@platform.test>', replyTo: 'office@grace.test' });
    expect(createMessageLog).toHaveBeenCalledWith(expect.objectContaining({ via: 'platform', status: 'sent' }));

    countPlatformMessagesSince.mockResolvedValue(2);
    const over = await send();
    expect(over.status).toBe('failed');
    expect(over.detail).toMatch(/daily limit/i);
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it('uses the org own SendGrid key and never the platform transport', async () => {
    org({ email: { provider: 'sendgrid', credentials: encryptCredentials({ apiKey: 'SG.own', from: 'shop@grace.test' }) } });
    hasAddon.mockResolvedValue(true);
    expect((await send()).status).toBe('sent');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.sendgrid.com/v3/mail/send');
    expect(init.headers.Authorization).toBe('Bearer SG.own');
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('does not borrow the platform From for an own provider with no From address', async () => {
    org({ email: { provider: 'sendgrid', credentials: encryptCredentials({ apiKey: 'SG.own' }) } });
    expect((await send()).status).toBe('failed');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends Postmark and Mailgun through plain HTTPS', async () => {
    org({ email: { provider: 'postmark', credentials: encryptCredentials({ apiKey: 'pm', from: 'a@grace.test' }) } });
    fetchMock.mockResolvedValue({ ok: true, status: 200, headers: new Headers(), text: async () => '', json: async () => ({ MessageID: 'p1' }) });
    expect((await send()).messageId).toBe('p1');
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.postmarkapp.com/email');

    org({ email: { provider: 'mailgun', credentials: encryptCredentials({ apiKey: 'mg', domain: 'mg.grace.test', from: 'a@grace.test' }) } });
    fetchMock.mockResolvedValue({ ok: true, status: 200, headers: new Headers(), text: async () => '', json: async () => ({ id: 'g1' }) });
    expect((await send()).messageId).toBe('g1');
    expect(fetchMock.mock.calls[1][0]).toBe('https://api.mailgun.net/v3/mg.grace.test/messages');
  });
});

describe('hosted email, platform purpose', () => {
  it('provisioning mail still goes out through the platform transport', async () => {
    org(null);
    const r = await send({ ...MSG, purpose: 'platform' } as typeof MSG);
    expect(r.status).toBe('sent');
    expect(sendMail.mock.calls[0][0].from).toBe('noreply@platform.test');
  });
});

describe('standalone', () => {
  it('keeps the environment fallback when settings are untouched', async () => {
    hosted = false;
    org(null);
    expect((await sendEmail(MSG)).status).toBe('sent');
    expect(hasAddon).not.toHaveBeenCalled();
  });
});

describe('hosted SMS', () => {
  const sms = () => runWithOrg(ORG, () => sendSms('5551234567', 'hi', 'test'));

  it('is unavailable with nothing set up', async () => {
    org(null);
    expect(await sms()).toEqual({ status: 'failed', detail: 'SMS is not set up for this organization' });
    expect(smsSend).not.toHaveBeenCalled();
  });

  it('uses the platform account with the add-on, until the cap', async () => {
    config.platformSms.accountSid = 'ACplat';
    config.platformSms.authToken = 'tok';
    config.platformSms.from = '+15550000000';
    config.platformSms.dailyCap = 1;
    org({ sms: { provider: 'platform' } });
    hasAddon.mockResolvedValue(true);
    expect((await sms()).status).toBe('sent');
    expect(smsSend.mock.calls[0][1]).toMatchObject({ accountSid: 'ACplat' });
    countPlatformMessagesSince.mockResolvedValue(1);
    expect((await sms()).status).toBe('failed');
    expect(smsSend).toHaveBeenCalledTimes(1);
  });

  it('uses the org own Twilio account', async () => {
    org({ sms: { provider: 'twilio', credentials: encryptCredentials({ accountSid: 'ACown', authToken: 't', from: '+1' }) } });
    hasAddon.mockResolvedValue(true);
    expect((await sms()).status).toBe('sent');
    expect(smsSend.mock.calls[0][1]).toMatchObject({ accountSid: 'ACown' });
  });
});

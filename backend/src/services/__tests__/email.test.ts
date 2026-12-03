import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const sendMail = vi.fn();
const createTransport = vi.fn(() => ({ sendMail }));

vi.mock('nodemailer', () => ({ default: { createTransport }, createTransport }));

const getSettings = vi.fn();
const createMessageLog = vi.fn();
vi.mock('../database', () => ({
  default: { getAdapter: () => ({ getSettings, createMessageLog }) },
}));

const { default: config } = await import('../../config');
const { sendEmail, resetEmailTransport } = await import('../email');
const { encryptCredentials } = await import('../credentialCrypto');

const MESSAGE = { to: 'buyer@example.com', subject: 'Receipt', text: 'Total $10.80' };

const original = { ...config.email };

beforeEach(() => {
  vi.clearAllMocks();
  resetEmailTransport();
  sendMail.mockResolvedValue({ messageId: 'm1' });
  getSettings.mockReset();
  getSettings.mockResolvedValue(null);
  createMessageLog.mockReset();
  createMessageLog.mockResolvedValue(undefined);
});

afterEach(() => {
  Object.assign(config.email, original);
  vi.unstubAllGlobals();
});

describe('the console adapter', () => {
  it('reports "logged", never "sent"', async () => {
    // It is the default. Calling a log entry a delivery is what made the resend
    // history untrustworthy in the first place.
    config.email.adapter = 'console';

    expect((await sendEmail(MESSAGE)).status).toBe('logged');
  });
});

describe('attachments', () => {
  const PDF = Buffer.from('%PDF-1.3 secret-bytes');
  const WITH_PDF = { ...MESSAGE, attachments: [{ filename: 'INV-1.pdf', content: PDF, contentType: 'application/pdf' }] };

  it('names and sizes them in the console log without writing their bytes', async () => {
    const { default: logger } = await import('../../utils/logger');
    const info = vi.spyOn(logger, 'info').mockImplementation(() => logger);
    config.email.adapter = 'console';

    expect((await sendEmail(WITH_PDF)).status).toBe('logged');

    const line = String(info.mock.calls.at(-1)?.[0]);
    expect(line).toContain(`INV-1.pdf (${PDF.length} bytes)`);
    expect(line).not.toContain('secret-bytes');
    info.mockRestore();
  });

  it('passes them to SMTP as buffers', async () => {
    config.email.adapter = 'smtp';
    config.email.smtp = { host: 'mail.example.com', port: 587, secure: false };

    await sendEmail(WITH_PDF);

    expect(sendMail.mock.calls[0][0].attachments).toEqual([{ filename: 'INV-1.pdf', content: PDF, contentType: 'application/pdf' }]);
  });

  it('passes them to Resend as base64', async () => {
    config.email.adapter = 'resend';
    config.email.resendApiKey = 'key';
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);

    await sendEmail(WITH_PDF);

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.attachments).toEqual([{ filename: 'INV-1.pdf', content: PDF.toString('base64') }]);
  });
});

describe('the SMTP adapter', () => {
  it('sends through the configured server', async () => {
    config.email.adapter = 'smtp';
    config.email.smtp = { host: 'mail.example.com', port: 587, secure: false, user: 'u', password: 'p' };

    const result = await sendEmail(MESSAGE);

    expect(result.status).toBe('sent');
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ to: 'buyer@example.com' }));
  });

  it('omits auth entirely when no user is configured', async () => {
    // Anonymous relays exist. Passing an empty credential makes the server
    // reject the session rather than accept it unauthenticated.
    config.email.adapter = 'smtp';
    config.email.smtp = { host: 'mail.example.com' };

    await sendEmail(MESSAGE);

    expect(createTransport.mock.calls[0][0]).toMatchObject({ auth: undefined });
  });

  it('fails rather than pretending, when SMTP is selected but not configured', async () => {
    config.email.adapter = 'smtp';
    config.email.smtp = undefined;

    const result = await sendEmail(MESSAGE);

    expect(result.status).toBe('failed');
    expect(result.detail).toMatch(/not configured/);
  });

  it('turns a transport failure into a result rather than an exception', async () => {
    // On a resend the send *is* the request; throwing leaves the caller
    // guessing where a reportable outcome would have told them.
    config.email.adapter = 'smtp';
    config.email.smtp = { host: 'mail.example.com' };
    sendMail.mockRejectedValue(new Error('mailbox full'));

    const result = await sendEmail(MESSAGE);

    expect(result).toMatchObject({ status: 'failed', detail: 'mailbox full' });
  });

  it('builds the transport once across sends', async () => {
    config.email.adapter = 'smtp';
    config.email.smtp = { host: 'mail.example.com' };

    await sendEmail(MESSAGE);
    await sendEmail(MESSAGE);

    expect(createTransport).toHaveBeenCalledTimes(1);
  });
});

describe('the Resend adapter', () => {
  it('posts the message and reports success', async () => {
    config.email.adapter = 'resend';
    config.email.resendApiKey = 'key';
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);

    expect((await sendEmail(MESSAGE)).status).toBe('sent');
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.resend.com/emails');
  });

  it('keeps the reason a rejection came back with', async () => {
    // "Email failed" with no reason leaves nothing to act on; the body says
    // whether it was the key or the sending domain.
    config.email.adapter = 'resend';
    config.email.resendApiKey = 'key';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 422, text: async () => 'domain not verified' })
    );

    const result = await sendEmail(MESSAGE);

    expect(result.status).toBe('failed');
    expect(result.detail).toMatch(/domain not verified/);
  });

  it('fails when selected without an API key', async () => {
    config.email.adapter = 'resend';
    config.email.resendApiKey = undefined;

    expect((await sendEmail(MESSAGE)).status).toBe('failed');
  });
});

describe('provider chosen in Settings', () => {
  const settingsWith = (providers: Record<string, unknown>) => ({ providers });

  it('returns failed "Email is off", never sent, when the provider is off', async () => {
    getSettings.mockResolvedValue(settingsWith({ email: 'off' }));
    config.email.adapter = 'smtp';
    config.email.smtp = { host: 'mail.example.com' };

    const result = await sendEmail(MESSAGE);

    expect(result).toEqual({ status: 'failed', detail: 'Email is off' });
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('falls back to the environment adapter when no provider is set', async () => {
    getSettings.mockResolvedValue(settingsWith({}));
    config.email.adapter = 'smtp';
    config.email.smtp = { host: 'env.example.com' };

    expect((await sendEmail(MESSAGE)).status).toBe('sent');
    expect(createTransport.mock.calls[0][0]).toMatchObject({ host: 'env.example.com' });
  });

  it('uses credentials stored encrypted in Settings', async () => {
    process.env.CREDENTIALS_KEY = 'test-credentials-key-0123456789abcdef';
    const credentials = encryptCredentials({ host: 'db.example.com', password: 'hunter2', user: 'u' });
    expect(credentials.password).toMatch(/^enc:v1:/);
    getSettings.mockResolvedValue(settingsWith({ email: { provider: 'smtp', credentials } }));

    const result = await sendEmail(MESSAGE);

    expect(result.status).toBe('sent');
    expect(createTransport.mock.calls[0][0]).toMatchObject({
      host: 'db.example.com',
      auth: { user: 'u', pass: 'hunter2' },
    });
  });
});

describe('the message log', () => {
  it('writes one row per attempt with the outcome and provider id', async () => {
    config.email.adapter = 'smtp';
    config.email.smtp = { host: 'mail.example.com' };

    await sendEmail({ ...MESSAGE, template: 'receipt' });

    expect(createMessageLog).toHaveBeenCalledTimes(1);
    expect(createMessageLog).toHaveBeenCalledWith({
      channel: 'email',
      template: 'receipt',
      recipient: 'buyer@example.com',
      status: 'sent',
      providerMessageId: 'm1',
      error: undefined,
    });
  });

  it('records the reason on a failure and keeps logged distinct from sent', async () => {
    config.email.adapter = 'smtp';
    config.email.smtp = { host: 'mail.example.com' };
    sendMail.mockRejectedValue(new Error('mailbox full'));
    await sendEmail(MESSAGE);
    config.email.adapter = 'console';
    await sendEmail(MESSAGE);

    expect(createMessageLog.mock.calls[0][0]).toMatchObject({ status: 'failed', error: 'mailbox full' });
    expect(createMessageLog.mock.calls[1][0]).toMatchObject({ status: 'logged', template: 'custom' });
  });

  it('does not fail the send when the log cannot be written', async () => {
    config.email.adapter = 'console';
    createMessageLog.mockRejectedValue(new Error('db down'));

    expect((await sendEmail(MESSAGE)).status).toBe('logged');
  });
});

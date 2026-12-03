import { describe, it, expect, vi, afterEach } from 'vitest';
import { sendViaSendgrid, sendViaPostmark, sendViaMailgun } from '../emailTransports';

const MSG = {
  to: 'member@example.test',
  subject: 'Invoice',
  text: 'Hello',
  html: '<p>Hello</p>',
  attachments: [{ filename: 'inv.pdf', contentType: 'application/pdf', content: Buffer.from('pdf') }],
};
const TARGET = { from: 'shop@example.test', replyTo: 'office@example.test', apiKey: 'key-1', domain: 'mg.example.test' };

const ok = (json: unknown = {}, headers: Record<string, string> = {}) =>
  vi.fn().mockResolvedValue({ ok: true, status: 200, headers: new Headers(headers), json: async () => json, text: async () => '' });
const refusedWith = (status: number, body: string) =>
  vi.fn().mockResolvedValue({ ok: false, status, headers: new Headers(), json: async () => ({}), text: async () => body });

afterEach(() => vi.unstubAllGlobals());

describe.each([
  ['SendGrid', sendViaSendgrid, 'https://api.sendgrid.com/v3/mail/send'],
  ['Postmark', sendViaPostmark, 'https://api.postmarkapp.com/email'],
  ['Mailgun', sendViaMailgun, 'https://api.mailgun.net/v3/mg.example.test/messages'],
] as const)('%s transport', (name, send, url) => {
  it('refuses without credentials and never calls the provider', async () => {
    const fetchMock = ok();
    vi.stubGlobal('fetch', fetchMock);
    const result = await send({ from: TARGET.from }, MSG);
    expect(result.status).toBe('failed');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('posts to the provider with a timeout and reports it sent', async () => {
    const fetchMock = ok({ MessageID: 'pm-1', id: 'mg-1' }, { 'x-message-id': 'sg-1' });
    vi.stubGlobal('fetch', fetchMock);
    const result = await send(TARGET, MSG);
    expect(fetchMock.mock.calls[0][0]).toBe(url);
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    expect(result).toMatchObject({ status: 'sent', detail: `Accepted by ${name}` });
    expect(result.messageId).toBeTruthy();
  });

  it('reports a refusal with the status and never the API key', async () => {
    vi.stubGlobal('fetch', refusedWith(401, 'bad credentials'));
    const result = await send(TARGET, MSG);
    expect(result.status).toBe('failed');
    expect(result.detail).toContain(`${name} refused it (401): bad credentials`);
    expect(result.detail).not.toContain(TARGET.apiKey);
  });
});

it('SendGrid sends the reply-to and attachments in its JSON body', async () => {
  const fetchMock = ok();
  vi.stubGlobal('fetch', fetchMock);
  await sendViaSendgrid(TARGET, MSG);
  const body = JSON.parse(fetchMock.mock.calls[0][1].body);
  expect(body.reply_to).toEqual({ email: TARGET.replyTo });
  expect(body.attachments[0]).toMatchObject({ filename: 'inv.pdf', content: Buffer.from('pdf').toString('base64') });
});

it('Postmark sends the reply-to and attachments in its JSON body', async () => {
  const fetchMock = ok({ MessageID: 'pm-1' });
  vi.stubGlobal('fetch', fetchMock);
  await sendViaPostmark(TARGET, MSG);
  const body = JSON.parse(fetchMock.mock.calls[0][1].body);
  expect(body).toMatchObject({ ReplyTo: TARGET.replyTo, HtmlBody: MSG.html });
  expect(body.Attachments[0].Name).toBe('inv.pdf');
});

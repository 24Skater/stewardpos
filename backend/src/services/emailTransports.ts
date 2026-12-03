import type { EmailAttachment, EmailMessage, EmailResult } from './email';

/** Plain-HTTPS transports for the shop's own SendGrid, Mailgun or Postmark account. No SDKs. */

/** A hung provider must not hold a request or job open. */
export const HTTP_TIMEOUT_MS = 10_000;

interface ApiTarget {
  from: string;
  replyTo?: string;
  apiKey?: string;
  /** Mailgun only. */
  domain?: string;
  /** Mailgun only: 'eu' uses the EU endpoint. */
  region?: string;
}

const refused = (name: string, status: number, body: string): EmailResult => ({
  status: 'failed',
  detail: `${name} refused it (${status}): ${body.slice(0, 200)}`,
});

const b64 = (a: EmailAttachment): string => a.content.toString('base64');

export async function sendViaSendgrid(t: ApiTarget, m: EmailMessage): Promise<EmailResult> {
  if (!t.apiKey) return { status: 'failed', detail: 'SendGrid is selected but no API key is set' };
  const res = await fetch('https://api.sendgrid.com/v3/mail/send', {
    method: 'POST',
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    headers: { Authorization: `Bearer ${t.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      personalizations: [{ to: [{ email: m.to }] }],
      from: { email: t.from },
      ...(t.replyTo ? { reply_to: { email: t.replyTo } } : {}),
      subject: m.subject,
      content: [{ type: 'text/plain', value: m.text }, ...(m.html ? [{ type: 'text/html', value: m.html }] : [])],
      ...(m.attachments?.length
        ? { attachments: m.attachments.map((a) => ({ filename: a.filename, type: a.contentType, content: b64(a) })) }
        : {}),
    }),
  });
  if (!res.ok) return refused('SendGrid', res.status, await res.text().catch(() => ''));
  const id = res.headers.get('x-message-id');
  return { status: 'sent', detail: 'Accepted by SendGrid', ...(id ? { messageId: id } : {}) };
}

export async function sendViaPostmark(t: ApiTarget, m: EmailMessage): Promise<EmailResult> {
  if (!t.apiKey) return { status: 'failed', detail: 'Postmark is selected but no server token is set' };
  const res = await fetch('https://api.postmarkapp.com/email', {
    method: 'POST',
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    headers: { 'X-Postmark-Server-Token': t.apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      From: t.from,
      To: m.to,
      Subject: m.subject,
      TextBody: m.text,
      ...(m.html ? { HtmlBody: m.html } : {}),
      ...(t.replyTo ? { ReplyTo: t.replyTo } : {}),
      ...(m.attachments?.length
        ? { Attachments: m.attachments.map((a) => ({ Name: a.filename, Content: b64(a), ContentType: a.contentType })) }
        : {}),
    }),
  });
  if (!res.ok) return refused('Postmark', res.status, await res.text().catch(() => ''));
  const body = (await res.json().catch(() => null)) as { MessageID?: string } | null;
  return { status: 'sent', detail: 'Accepted by Postmark', ...(body?.MessageID ? { messageId: body.MessageID } : {}) };
}

export async function sendViaMailgun(t: ApiTarget, m: EmailMessage): Promise<EmailResult> {
  if (!t.apiKey || !t.domain) return { status: 'failed', detail: 'Mailgun is selected but the API key or sending domain is not set' };
  const form = new FormData();
  form.set('from', t.from);
  form.set('to', m.to);
  form.set('subject', m.subject);
  form.set('text', m.text);
  if (m.html) form.set('html', m.html);
  if (t.replyTo) form.set('h:Reply-To', t.replyTo);
  for (const a of m.attachments ?? []) {
    form.append('attachment', new Blob([new Uint8Array(a.content)], { type: a.contentType }), a.filename);
  }
  const host = t.region === 'eu' ? 'api.eu.mailgun.net' : 'api.mailgun.net';
  const res = await fetch(`https://${host}/v3/${encodeURIComponent(t.domain)}/messages`, {
    method: 'POST',
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    headers: { Authorization: `Basic ${Buffer.from(`api:${t.apiKey}`).toString('base64')}` },
    body: form,
  });
  if (!res.ok) return refused('Mailgun', res.status, await res.text().catch(() => ''));
  const body = (await res.json().catch(() => null)) as { id?: string } | null;
  return { status: 'sent', detail: 'Accepted by Mailgun', ...(body?.id ? { messageId: body.id } : {}) };
}

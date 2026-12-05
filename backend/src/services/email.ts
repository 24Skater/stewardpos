import nodemailer, { type Transporter } from 'nodemailer';
import config from '../config';
import logger from '../utils/logger';
import db from './database';
import { providerFor, type FeatureSettings } from './features';
import { decryptCredentials } from './credentialCrypto';
import { isHosted } from './platform/domain';
import { hasAddon } from './platform/addons';
import { currentOrgId } from './orgContext';
import { assertPublicHost } from './ssrfGuard';
import { sendViaMailgun, sendViaPostmark, sendViaSendgrid } from './emailTransports';
import { HTTP_TIMEOUT_MS } from './emailTransports';
import { ADDON_INACTIVE, NOT_SET_UP, bareAddress, capMessage, displayName, overDailyCap, type MailPurpose } from './tenantMail';

/**
 * Outbound email.
 *
 * The receipt resend endpoint used to record `status: 'sent'` and reply
 * "Receipt sent to …" without anything being sent. A shop reading its own
 * resend history would see a customer had been emailed when they had not — the
 * worst kind of wrong, because it looks like evidence.
 */
export type EmailStatus = 'sent' | 'failed' | 'logged';

export interface EmailAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
}

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** Recorded in the delivery log, e.g. 'receipt'. */
  template?: string;
  /** The body carries a secret (a gift card code): the console adapter must not write it to the server log. */
  sensitive?: boolean;
  attachments?: EmailAttachment[];
  /** Only provisioning and password mail pass 'platform'; the default is the org's own choice. */
  purpose?: MailPurpose;
}

export interface EmailResult {
  status: EmailStatus;
  /** Why it failed, or how it was handled. Recorded, and shown to the caller. */
  detail: string;
  /** What to show a person when `detail` could carry a server banner or hostname (connection errors). */
  publicDetail?: string;
  /** The provider's id for the message, when it gave one. */
  messageId?: string;
}

interface SmtpConfig {
  host?: string;
  port?: number;
  secure?: boolean;
  user?: string;
  password?: string;
}

/** Where a message goes, decided from Settings first and the environment second. */
interface EmailTarget {
  adapter: 'smtp' | 'resend' | 'sendgrid' | 'mailgun' | 'postmark' | 'console' | 'off' | 'unavailable';
  from: string;
  smtp?: SmtpConfig;
  resendApiKey?: string;
  apiKey?: string;
  domain?: string;
  region?: string;
  replyTo?: string;
  /** Sent through the platform add-on: counted against the daily cap. */
  via?: 'platform';
  /** Why a send cannot go out, for 'unavailable'. */
  detail?: string;
}

const unavailable = (detail: string): EmailTarget => ({ adapter: 'unavailable', from: '', detail });

function envTarget(): EmailTarget {
  return { adapter: config.email.adapter, from: config.email.from, smtp: config.email.smtp, resendApiKey: config.email.resendApiKey };
}

/**
 * Settings win once an admin has chosen a provider; an install that has never
 * touched the setting keeps using the environment, so upgrading changes nothing.
 * An explicit `off` is honoured: it is a choice, not an absence.
 */
export const SMTP_HOST_REFUSED = 'That SMTP host is not allowed: it must resolve to a public address';

/** True when every address the host resolves to is public. Run on save and again before every send. */
export async function isPublicSmtpHost(host: string): Promise<boolean> {
  try {
    await assertPublicHost(host.trim().toLowerCase());
    return true;
  } catch {
    return false;
  }
}

async function resolveTarget(settings: FeatureSettings | null, purpose: MailPurpose = 'tenant'): Promise<EmailTarget> {
  const hosted = isHosted();
  // Hosted: the platform's own mail uses the platform transport; an org's mail never falls back to it.
  if (hosted && purpose === 'platform') return envTarget();

  const entry = settings?.providers?.email;
  if (!hosted && entry == null) return envTarget();

  const provider = providerFor(settings, 'email');
  if (hosted) {
    if (provider === 'off') return unavailable(NOT_SET_UP.email);
    if (provider === 'platform') return platformTarget(settings);
  }
  const stored = (entry as { credentials?: Record<string, unknown> }).credentials ?? {};
  const c = decryptCredentials(stored);
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
  // Hosted: an own provider with no From address is not set up; it must not borrow the platform's.
  const from = str(c.from) ?? (hosted ? '' : config.email.from);
  if (hosted && !from) return unavailable(NOT_SET_UP.email);
  const replyTo = hosted ? str((settings as { storeEmail?: unknown } | null)?.storeEmail) : undefined;

  if (provider === 'smtp') {
    // Hosted: a tenant must not aim the server's SMTP client at loopback, the LAN or cloud metadata.
    const host = str(c.host);
    if (hosted && host && !(await isPublicSmtpHost(host))) return unavailable(SMTP_HOST_REFUSED);
    return {
      adapter: 'smtp',
      from,
      replyTo,
      smtp: {
        host: str(c.host),
        port: c.port ? Number(c.port) : undefined,
        secure: c.secure === true || c.secure === 'true',
        user: str(c.user),
        password: str(c.password),
      },
    };
  }
  if (provider === 'resend') {
    return { adapter: 'resend', from, resendApiKey: str(c.apiKey), replyTo };
  }
  if (provider === 'sendgrid' || provider === 'mailgun' || provider === 'postmark') {
    return { adapter: provider, from, apiKey: str(c.apiKey), domain: str(c.domain), region: str(c.region), replyTo };
  }
  return { adapter: 'off', from };
}

/** The add-on: fixed platform From, the org's name as display name, the org's Reply-To. */
async function platformTarget(settings: FeatureSettings | null): Promise<EmailTarget> {
  if (!(await hasAddon(currentOrgId(), 'email'))) return unavailable(ADDON_INACTIVE.email);
  const s = settings as { storeName?: unknown; storeEmail?: unknown } | null;
  const name = displayName(s?.storeName);
  const address = bareAddress(config.email.from);
  const replyTo = typeof s?.storeEmail === 'string' && s.storeEmail ? s.storeEmail : undefined;
  return { ...envTarget(), from: name ? `"${name}" <${address}>` : address, replyTo, via: 'platform' };
}

/** Built once per distinct config; a transport per message would open a connection per message. */
let transporter: Transporter | null = null;
let transporterKey = '';

function smtpTransport(smtp: SmtpConfig | undefined): Transporter | null {
  if (!smtp?.host) {
    logger.warn('Email adapter is "smtp" but no SMTP host is set; not sending');
    return null;
  }

  const key = JSON.stringify(smtp);
  if (!transporter || key !== transporterKey) {
    transporter = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port ?? 587,
      secure: smtp.secure ?? false,
      // Anonymous relays exist; only pass auth when there is some, or nodemailer
      // offers an empty credential and the server rejects the session.
      auth: smtp.user ? { user: smtp.user, pass: smtp.password } : undefined,
    });
    transporterKey = key;
  }
  return transporter;
}

async function sendViaSmtp(target: EmailTarget, message: EmailMessage): Promise<EmailResult> {
  const transport = smtpTransport(target.smtp);
  if (!transport) {
    return { status: 'failed', detail: 'SMTP is selected but not configured' };
  }

  const info = await transport.sendMail({
    from: target.from,
    ...(target.replyTo ? { replyTo: target.replyTo } : {}),
    to: message.to,
    subject: message.subject,
    text: message.text,
    html: message.html,
    attachments: message.attachments?.map((a) => ({ filename: a.filename, content: a.content, contentType: a.contentType })),
  });
  return {
    status: 'sent',
    detail: 'Delivered to the SMTP server',
    ...(info?.messageId ? { messageId: String(info.messageId) } : {}),
  };
}

async function sendViaResend(target: EmailTarget, message: EmailMessage): Promise<EmailResult> {
  if (!target.resendApiKey) {
    return { status: 'failed', detail: 'Resend is selected but no API key is set' };
  }

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    headers: { Authorization: `Bearer ${target.resendApiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: target.from,
      ...(target.replyTo ? { reply_to: target.replyTo } : {}),
      to: [message.to],
      subject: message.subject,
      text: message.text,
      ...(message.html ? { html: message.html } : {}),
      // Resend takes attachment bytes as base64.
      ...(message.attachments?.length
        ? { attachments: message.attachments.map((a) => ({ filename: a.filename, content: a.content.toString('base64') })) }
        : {}),
    }),
  });

  if (!response.ok) {
    // The body carries the reason — a rejected domain, a bad key — and losing it
    // leaves "email failed" with nothing to act on.
    const body = await response.text().catch(() => '');
    return { status: 'failed', detail: `Resend refused it (${response.status}): ${body.slice(0, 200)}` };
  }
  const body = (await Promise.resolve(response.json?.()).catch(() => null)) as { id?: string } | null;
  return { status: 'sent', detail: 'Accepted by Resend', ...(body?.id ? { messageId: body.id } : {}) };
}

function describeAttachments(attachments: EmailAttachment[] | undefined): string {
  if (!attachments?.length) return '';
  return ` | attachments: ${attachments.map((a) => `${a.filename} (${a.content.length} bytes)`).join(', ')}`;
}

async function deliver(target: EmailTarget, message: EmailMessage): Promise<EmailResult> {
  switch (target.adapter) {
    case 'smtp':
      return sendViaSmtp(target, message);
    case 'resend':
      return sendViaResend(target, message);
    case 'sendgrid':
      return sendViaSendgrid(target, message);
    case 'mailgun':
      return sendViaMailgun(target, message);
    case 'postmark':
      return sendViaPostmark(target, message);
    case 'unavailable':
      return { status: 'failed', detail: target.detail ?? NOT_SET_UP.email };
    case 'off':
      return { status: 'failed', detail: 'Email is off' };
    default:
      logger.info(
        `[email:console] To: ${message.to} | ${message.subject}${message.sensitive ? ' | body withheld' : `\n${message.text}`}${describeAttachments(message.attachments)}`
      );
      return {
        status: 'logged',
        detail: 'Written to the server log; no mail adapter is configured',
      };
  }
}

/** One row per attempt. A log failure must not turn a delivered email into an error. */
async function recordAttempt(message: EmailMessage, result: EmailResult, via?: 'platform'): Promise<void> {
  try {
    await db.getAdapter().createMessageLog({
      channel: 'email',
      template: message.template ?? 'custom',
      recipient: message.to,
      status: result.status,
      providerMessageId: result.messageId,
      error: result.status === 'failed' ? result.detail : undefined,
      ...(via ? { via } : {}),
    });
  } catch (error) {
    logger.error('Could not record the email in the message log', error);
  }
}

/**
 * Send a message, reporting honestly what happened.
 *
 * Never throws: a receipt that could not be emailed must not fail the request
 * that triggered it, and on a resend the send *is* the request — so the caller
 * gets a result to report rather than an exception to guess at.
 *
 * The `console` adapter returns `logged`, deliberately not `sent`. It is the
 * default, and calling a log entry a delivery is the bug this replaces.
 */
export async function sendEmail(message: EmailMessage): Promise<EmailResult> {
  let result: EmailResult;
  let via: 'platform' | undefined;
  try {
    const settings = (await db.getAdapter().getSettings()) as FeatureSettings | null;
    const target = await resolveTarget(settings, message.purpose);
    via = target.via;
    result =
      via && (await overDailyCap('email', config.email.platformDailyCap))
        ? { status: 'failed', detail: capMessage('email') }
        : await deliver(target, message);
  } catch (error) {
    logger.error('Email send failed', error);
    result = {
      status: 'failed',
      detail: error instanceof Error ? error.message : 'Unknown email failure',
      publicDetail: 'The mail server could not be reached or refused the message',
    };
  }
  await recordAttempt(message, result, result.status === 'sent' ? via : undefined);
  return result;
}

/** Exposed for tests; a transport built against one config must not outlive it. */
export function resetEmailTransport(): void {
  transporter = null;
  transporterKey = '';
}

import logger from '../utils/logger';
import db from './database';
import { providerFor, type FeatureSettings } from './features';
import { decryptCredentials } from './credentialCrypto';
import { createSmsAdapter } from '../sms/SmsAdapterFactory';
import { normalizePhone } from '../utils/phone';
import config from '../config';
import { isHosted } from './platform/domain';
import { hasAddon } from './platform/addons';
import { currentOrgId } from './orgContext';
import { ADDON_INACTIVE, NOT_SET_UP, capMessage, overDailyCap, type MailPurpose } from './tenantMail';

interface SmsTarget {
  provider: string;
  credentials: Record<string, unknown>;
  via?: 'platform';
  /** Why nothing can be sent. */
  unavailable?: string;
}

const unavailableSms = (unavailable: string): SmsTarget => ({ provider: 'off', credentials: {}, unavailable });

function platformSmsTarget(): SmsTarget {
  const { accountSid, authToken, from } = config.platformSms;
  return { provider: 'twilio', credentials: { accountSid, authToken, from }, via: 'platform' };
}

/**
 * Standalone: the stored provider (unchanged). Hosted: only the org's own Twilio account, or the platform
 * account when the org picked the add-on and the console says it has it. Anything else is unavailable;
 * an org's text never falls back to the platform. Only 'platform' purpose uses the platform account unasked.
 */
async function resolveTarget(settings: FeatureSettings | null, purpose: MailPurpose = 'tenant'): Promise<SmsTarget> {
  const entry = settings?.providers?.sms as { credentials?: Record<string, unknown> } | undefined;
  const provider = providerFor(settings, 'sms');
  const own = () => ({ provider, credentials: decryptCredentials(entry?.credentials ?? {}) });
  if (!isHosted()) return own();
  if (purpose === 'platform') return platformSmsTarget();
  if (provider === 'platform') {
    return (await hasAddon(currentOrgId(), 'sms')) ? platformSmsTarget() : unavailableSms(ADDON_INACTIVE.sms);
  }
  return provider === 'twilio' ? own() : unavailableSms(NOT_SET_UP.sms);
}

export type SmsStatus = 'sent' | 'failed' | 'suppressed';

export interface SmsResult {
  status: SmsStatus;
  detail: string;
  messageId?: string;
}

interface QuietHours {
  start: string;
  end: string;
}

const HHMM = /^(\d{2}):(\d{2})$/;

function minutesOf(value: string): number | null {
  const m = HHMM.exec(value);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** True when `now`, read in the store's time zone, falls in [start, end); a window may span midnight. */
export function inQuietHours(quiet: QuietHours | undefined, timeZone: string, now: Date = new Date()): boolean {
  const start = quiet ? minutesOf(quiet.start) : null;
  const end = quiet ? minutesOf(quiet.end) : null;
  if (start === null || end === null || start === end) return false;

  let zone = timeZone;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
  } catch {
    zone = 'UTC';
  }
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const at =
    Number(parts.find((p) => p.type === 'hour')?.value) * 60 + Number(parts.find((p) => p.type === 'minute')?.value);
  return start < end ? at >= start && at < end : at >= start || at < end;
}

async function recordAttempt(to: string, template: string, result: SmsResult, via?: 'platform'): Promise<void> {
  try {
    await db.getAdapter().createMessageLog({
      channel: 'sms',
      template,
      recipient: to,
      status: result.status,
      providerMessageId: result.messageId,
      error: result.status === 'sent' ? undefined : result.detail,
      ...(via ? { via } : {}),
    });
  } catch (error) {
    logger.error('Could not record the SMS in the message log', error);
  }
}

const STOP_NOTICE = ' Reply STOP to opt out.';

/**
 * Every text says how to stop, unless it already tells the reader to reply or text STOP. A bare "stop"
 * (a store called Bus Stop Cafe) is not an instruction, so it still gets the notice.
 */
export function withStopNotice(body: string): string {
  return /\b(reply|text|send)\s+stop\b/i.test(body) ? body : `${body}${STOP_NOTICE}`;
}

async function attempt(to: string, body: string, purpose?: MailPurpose): Promise<{ result: SmsResult; via?: 'platform' }> {
  const adapter = db.getAdapter();
  const settings = (await adapter.getSettings()) as (FeatureSettings & { timezone?: string }) | null;
  const target = await resolveTarget(settings, purpose);
  if (target.unavailable) return { result: { status: 'failed', detail: target.unavailable } };
  const port = createSmsAdapter({ provider: target.provider, credentials: target.credentials });

  // Informational texts only (pickup ready, membership reminder, test): only an explicit opt-out blocks them.
  // Any future marketing SMS must require 'opted_in' instead.
  if ((await adapter.getSmsConsent(to)) === 'opted_out') {
    return { result: { status: 'suppressed', detail: 'This number opted out of texts' } };
  }
  const quiet = settings?.providers?.smsQuietHours as QuietHours | undefined;
  if (inQuietHours(quiet, settings?.timezone || 'UTC')) {
    return { result: { status: 'suppressed', detail: 'Inside quiet hours' } };
  }
  if (target.via && (await overDailyCap('sms', config.platformSms.dailyCap))) {
    return { result: { status: 'failed', detail: capMessage('sms') } };
  }

  const { messageId } = await port.send(to, withStopNotice(body));
  return {
    result: { status: 'sent', detail: 'Accepted by the SMS provider', ...(messageId ? { messageId } : {}) },
    via: target.via,
  };
}

/**
 * Send a text, reporting honestly what happened. Never throws; every attempt is logged.
 * Opt-out model: a number with no consent row is texted; one recorded as opted out (STOP reply or the customer form)
 * is suppressed. The check is here, not in callers.
 */
export async function sendSms(to: string, body: string, template: string, purpose?: MailPurpose): Promise<SmsResult> {
  const phone = String(normalizePhone(to));
  let result: SmsResult;
  let via: 'platform' | undefined;
  if (!/^\d{10}$/.test(phone)) {
    result = { status: 'failed', detail: 'Phone must be a 10-digit number' };
  } else {
    try {
      ({ result, via } = await attempt(phone, body, purpose));
    } catch (error) {
      logger.error('SMS send failed', error);
      result = { status: 'failed', detail: error instanceof Error ? error.message : 'Unknown SMS failure' };
    }
  }
  await recordAttempt(phone, template, result, via);
  return result;
}

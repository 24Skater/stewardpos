import crypto from 'crypto';
import config from '../config';

/**
 * The OAuth `state` for the QuickBooks connect flow: an HMAC-signed `{orgId, userId, nonce, exp}`.
 * The browser comes back to the callback with no Bearer token, so this is what ties the callback to the
 * org and user that started it. The nonce is also stored on the org's connection row and spent there, so
 * a state works once.
 */
export interface QboState {
  orgId: string;
  userId: string;
  nonce: string;
  /** Epoch ms. */
  exp: number;
}

export const STATE_TTL_MS = 10 * 60 * 1000;

// A separate key from the JWT secret itself, so a state can never be mistaken for a token or the reverse.
const sign = (body: string): string =>
  crypto.createHmac('sha256', `qbo-state:${config.jwt.secret}`).update(body).digest('base64url');

export function newNonce(): string {
  return crypto.randomBytes(24).toString('base64url');
}

export function signState(state: QboState): string {
  const body = Buffer.from(JSON.stringify(state)).toString('base64url');
  return `${body}.${sign(body)}`;
}

/** The state, or null when it is malformed, forged or past its expiry. */
export function verifyState(token: unknown, nowMs: number): QboState | null {
  if (typeof token !== 'string') return null;
  const [body, sig, extra] = token.split('.');
  if (!body || !sig || extra !== undefined) return null;
  const expected = Buffer.from(sign(body));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
  try {
    const s = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Partial<QboState>;
    const ok = typeof s.orgId === 'string' && typeof s.userId === 'string' && typeof s.nonce === 'string' && typeof s.exp === 'number';
    return ok && (s.exp as number) > nowMs ? (s as QboState) : null;
  } catch {
    return null;
  }
}

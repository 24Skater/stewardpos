import bcrypt from 'bcryptjs';
import type { DatabaseAdapter } from './database';
import type { CustomerDisplay } from '../adapters/db/customerDisplays';
import { BCRYPT_ROUNDS } from './hashing';
import {
  DUMMY_HASH,
  PAIRING_CODE_GROUP_SIZE,
  PAIRING_CODE_LENGTH,
  PAIRING_CODE_TTL_MS,
  formatPairingCode,
  generateDeviceToken,
  generatePairingCode,
  normalizePairingCode,
} from './registerEnrolment';

/**
 * Pairing for customer-facing displays: the same short-lived single-use code and prefix + bcrypt
 * token as a till (see registerEnrolment.ts), but a separate credential with its own `sdt_` prefix,
 * so a display token can never verify as a till token or the other way round.
 */

export const DISPLAY_TOKEN_TAG = 'sdt';

export type IssueDisplayCodeResult =
  | { display: CustomerDisplay; code: string; formattedCode: string }
  | 'register_not_found'
  | 'retired';

export async function issueDisplayCode(
  adapter: DatabaseAdapter,
  orgId: string,
  registerId: string,
  opts: { isTouch: boolean; userId: string | null }
): Promise<IssueDisplayCodeResult> {
  const register = await adapter.getRegisterById(registerId);
  // A register of another org reads as missing, never as forbidden.
  if (!register || String(register.orgId) !== orgId) return 'register_not_found';
  if (register.status === 'retired') return 'retired';

  const code = generatePairingCode();
  const display = await adapter.createCustomerDisplay({
    orgId,
    registerId,
    isTouch: opts.isTouch,
    pairingCodePrefix: code.slice(0, PAIRING_CODE_GROUP_SIZE),
    pairingCodeHash: await bcrypt.hash(code, BCRYPT_ROUNDS),
    pairingExpiresAt: Date.now() + PAIRING_CODE_TTL_MS,
    createdBy: opts.userId,
    nowMs: Date.now(),
  });
  return { display, code, formattedCode: formatPairingCode(code) };
}

export type RedeemDisplayCodeResult =
  | { token: string; display: CustomerDisplay }
  | 'unknown'
  | 'expired'
  | 'already_redeemed'
  | 'retired';

/** Every row sharing the code's prefix is compared, and a miss still runs a dummy compare (timing). */
export async function redeemDisplayCode(adapter: DatabaseAdapter, rawCode: string): Promise<RedeemDisplayCodeResult> {
  const code = normalizePairingCode(rawCode);
  const candidates =
    code.length === PAIRING_CODE_LENGTH
      ? await adapter.findCustomerDisplaysByPairingPrefix(code.slice(0, PAIRING_CODE_GROUP_SIZE))
      : [];

  let matched: CustomerDisplay | null = null;
  for (const candidate of candidates) {
    if (await bcrypt.compare(code, candidate.pairingCodeHash)) matched = candidate;
  }
  if (!matched) {
    await bcrypt.compare(code, DUMMY_HASH);
    return 'unknown';
  }

  // A revoked code is gone, not stale: do not tell an unauthenticated caller it ever existed.
  if (matched.revokedAt != null) return 'unknown';
  if (matched.enrolledAt != null) return 'already_redeemed';
  if (matched.pairingExpiresAt <= Date.now()) return 'expired';

  const register = await adapter.getRegisterById(matched.registerId);
  if (!register) return 'unknown';
  if (register.status === 'retired') return 'retired';

  const { token, prefix, hash } = generateDeviceToken(DISPLAY_TOKEN_TAG);
  const display = await adapter.redeemCustomerDisplay(matched.orgId, matched.id, {
    tokenPrefix: prefix,
    tokenHash: hash,
    enrolledAtMs: Date.now(),
  });
  if (!display) return 'already_redeemed';
  return { token, display };
}

export type VerifyDisplayTokenResult = { display: CustomerDisplay } | 'invalid' | 'revoked';

export async function verifyDisplayToken(adapter: DatabaseAdapter, rawToken: string): Promise<VerifyDisplayTokenResult> {
  const prefix = rawToken.split('_').slice(0, 2).join('_');
  const candidates = prefix.startsWith(`${DISPLAY_TOKEN_TAG}_`)
    ? await adapter.findCustomerDisplaysByTokenPrefix(prefix)
    : [];

  let matched: CustomerDisplay | null = null;
  for (const candidate of candidates) {
    if (candidate.tokenHash && (await bcrypt.compare(rawToken, candidate.tokenHash))) matched = candidate;
  }
  if (!matched) {
    await bcrypt.compare(rawToken, DUMMY_HASH);
    return 'invalid';
  }
  if (matched.revokedAt != null) return 'revoked';

  // A display of a retired register stops working with it.
  const register = await adapter.getRegisterById(matched.registerId);
  if (!register || register.status === 'retired' || String(register.orgId) !== matched.orgId) return 'invalid';
  return { display: matched };
}

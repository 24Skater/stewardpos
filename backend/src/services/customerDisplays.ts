import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import type { DbRow } from '../adapters/db/types';
import type { DatabaseAdapter } from './database';
import { BCRYPT_ROUNDS } from './hashing';
import { runWithOrg } from './orgContext';
import { findDisplayCredentialsByPrefix } from './systemDb';
import {
  DUMMY_HASH,
  PAIRING_CODE_GROUP_SIZE,
  PAIRING_CODE_LENGTH,
  PAIRING_CODE_TTL_MS,
  formatPairingCode,
  generatePairingCode,
  normalizePairingCode,
} from './registerEnrolment';

/**
 * Pairing and verifying a customer-facing display.
 *
 * Same model as a register's device credential (`registerEnrolment.ts`): a short single-use pairing
 * code read off the admin screen, redeemed for a token that is stored only as a bcrypt hash. The
 * token prefix differs (`sdt_`), the table differs, and the middleware that reads it differs, so a
 * display token is never accepted where a register token is, nor the reverse.
 */

export type IssueDisplayCodeResult =
  | { display: DbRow; code: string; formattedCode: string; expiresAt: number }
  | 'not_found'
  | 'retired';

export async function issueDisplayPairingCode(
  adapter: DatabaseAdapter,
  registerId: string,
  opts: { isTouch: boolean; userId: string | null }
): Promise<IssueDisplayCodeResult> {
  const register = await adapter.getRegisterById(registerId);
  if (!register) return 'not_found';
  if (register.status === 'retired') return 'retired';

  const code = generatePairingCode();
  const expiresAt = Date.now() + PAIRING_CODE_TTL_MS;
  const display = await adapter.createCustomerDisplay({
    registerId,
    isTouch: opts.isTouch,
    pairingCodePrefix: code.slice(0, PAIRING_CODE_GROUP_SIZE),
    pairingCodeHash: await bcrypt.hash(code, BCRYPT_ROUNDS),
    pairingExpiresAt: expiresAt,
    createdBy: opts.userId,
  });
  if (!display) return 'not_found';
  return { display, code, formattedCode: formatPairingCode(code), expiresAt };
}

export type RedeemDisplayCodeResult =
  | { token: string; display: DbRow }
  | 'unknown'
  | 'expired'
  | 'already_redeemed'
  | 'retired';

/** `sdt_<8 hex>_<64 hex>`: a plain prefix to look the row up, a secret that is only ever stored hashed. */
function generateDisplayToken(): { token: string; prefix: string; hash: string } {
  const prefix = 'sdt_' + crypto.randomBytes(4).toString('hex');
  const token = `${prefix}_${crypto.randomBytes(32).toString('hex')}`;
  return { token, prefix, hash: bcrypt.hashSync(token, BCRYPT_ROUNDS) };
}

/**
 * Redeem a display pairing code. Every row sharing the prefix is compared, and a miss still runs a
 * dummy compare, so response time does not reveal which prefixes exist. A revoked code reads as
 * unknown, so a caller cannot learn that a code once existed.
 */
export async function redeemDisplayCode(
  adapter: DatabaseAdapter,
  rawCode: string,
  /** Runs with the code's org before anything is redeemed; throws to refuse (host, subscription). */
  guard?: (orgId: string) => Promise<void>
): Promise<RedeemDisplayCodeResult> {
  const code = normalizePairingCode(rawCode);
  const candidates =
    code.length === PAIRING_CODE_LENGTH
      ? await findDisplayCredentialsByPrefix(adapter, 'pairing', code.slice(0, PAIRING_CODE_GROUP_SIZE))
      : [];

  let matched: DbRow | null = null;
  for (const candidate of candidates) {
    if (await bcrypt.compare(code, String(candidate.pairingCodeHash))) matched = candidate;
  }
  if (!matched) {
    await bcrypt.compare(code, DUMMY_HASH);
    return 'unknown';
  }

  if (matched.revokedAt != null) return 'unknown';
  if (matched.enrolledAt != null) return 'already_redeemed';
  if (Number(matched.pairingExpiresAt) <= Date.now()) return 'expired';

  const display = matched;
  await guard?.(String(display.orgId));
  return runWithOrg(String(display.orgId), async (): Promise<RedeemDisplayCodeResult> => {
    const register = await adapter.getRegisterById(String(display.registerId));
    if (!register) return 'unknown';
    if (register.status === 'retired') return 'retired';

    const { token, prefix, hash } = generateDisplayToken();
    const redeemed = await adapter.redeemCustomerDisplay(String(display.id), {
      tokenPrefix: prefix,
      tokenHash: hash,
      enrolledAt: Date.now(),
    });
    if (!redeemed) return 'already_redeemed';
    return { token, display: redeemed };
  });
}

export interface VerifiedDisplay {
  id: string;
  orgId: string;
  registerId: string;
  isTouch: boolean;
}

/** The display a token proves, or null for unknown, revoked, or a retired register. */
export async function verifyDisplayToken(
  adapter: DatabaseAdapter,
  rawToken: string
): Promise<VerifiedDisplay | null> {
  const prefix = rawToken.split('_').slice(0, 2).join('_');
  const candidates = await findDisplayCredentialsByPrefix(adapter, 'token', prefix);

  let matched: DbRow | null = null;
  for (const candidate of candidates) {
    if (!candidate.tokenHash) continue;
    if (await bcrypt.compare(rawToken, String(candidate.tokenHash))) matched = candidate;
  }
  if (!matched) {
    await bcrypt.compare(rawToken, DUMMY_HASH);
    return null;
  }
  if (matched.revokedAt != null) return null;

  const display = matched;
  const register = await runWithOrg(String(display.orgId), () => adapter.getRegisterById(String(display.registerId)));
  if (!register || register.status === 'retired') return null;

  return {
    id: String(matched.id),
    orgId: String(matched.orgId),
    registerId: String(matched.registerId),
    isTouch: matched.isTouch === true,
  };
}

/** What an admin may see of a display: never a hash, a prefix, or a code. */
export function displayView(row: DbRow): {
  id: string;
  registerId: string;
  isTouch: boolean;
  status: 'waiting' | 'paired';
  pairingExpiresAt: number | null;
  createdAt: number;
  enrolledAt: number | null;
} {
  const paired = row.enrolledAt != null;
  return {
    id: String(row.id),
    registerId: String(row.registerId),
    isTouch: row.isTouch === true,
    status: paired ? 'paired' : 'waiting',
    pairingExpiresAt: paired ? null : Number(row.pairingExpiresAt),
    createdAt: Number(row.createdAt),
    enrolledAt: paired ? Number(row.enrolledAt) : null,
  };
}

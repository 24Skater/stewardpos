import type { DbRow } from './types';
import { toMs } from './timeClock';

/** A paired (or pairing) customer-facing display. Hashes stay inside the service; routes never return this row. */
export interface CustomerDisplay {
  id: string;
  orgId: string;
  registerId: string;
  isTouch: boolean;
  pairingCodePrefix: string;
  pairingCodeHash: string;
  pairingExpiresAt: number;
  tokenPrefix: string | null;
  tokenHash: string | null;
  enrolledAt: number | null;
  createdBy: string | null;
  createdAt: number;
  revokedAt: number | null;
}

export interface NewCustomerDisplay {
  orgId: string;
  registerId: string;
  isTouch: boolean;
  pairingCodePrefix: string;
  pairingCodeHash: string;
  pairingExpiresAt: number;
  createdBy: string | null;
  nowMs: number;
}

const toMsOrNull = (value: unknown): number | null => (value == null ? null : toMs(value));

export function customerDisplayFromRow(row: DbRow): CustomerDisplay {
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    registerId: String(row.register_id),
    isTouch: row.is_touch === true || row.is_touch === 1,
    pairingCodePrefix: String(row.pairing_code_prefix),
    pairingCodeHash: String(row.pairing_code_hash),
    pairingExpiresAt: toMs(row.pairing_expires_at),
    tokenPrefix: row.token_prefix == null ? null : String(row.token_prefix),
    tokenHash: row.token_hash == null ? null : String(row.token_hash),
    enrolledAt: toMsOrNull(row.enrolled_at),
    createdBy: row.created_by == null ? null : String(row.created_by),
    createdAt: toMs(row.created_at),
    revokedAt: toMsOrNull(row.revoked_at),
  };
}

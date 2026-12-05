import { ConflictError, ValidationError } from '../../utils/errors';

/**
 * Loyalty rules both adapters apply while they hold the account's row lock. Pure, so Postgres and
 * SQLite cannot disagree about what is refused. Points are whole numbers; money is integer cents.
 */

export type LoyaltyTxnType = 'earn' | 'redeem' | 'adjust' | 'expire';

export interface LoyaltyTier {
  name: string;
  minPoints: number;
  multiplier: number;
}

export interface LoyaltyProgram {
  id: string;
  name: string;
  description: string | null;
  /** Points earned per $1 of net sales. */
  pointsPerDollar: number;
  /** Points that are worth $1 when redeemed. */
  pointsRedemptionRate: number;
  minPointsRedemption: number;
  tiers: LoyaltyTier[];
  isActive: boolean;
}

export type LoyaltyProgramInput = Omit<LoyaltyProgram, 'id' | 'isActive' | 'description'> & {
  description?: string | null;
};

export interface LoyaltyAccount {
  customerId: string;
  programId: string;
  points: number;
  lifetimePoints: number;
  tier: string;
  lastEarnAt: number | null;
}

export interface LoyaltyPointsChange {
  customerId: string;
  type: LoyaltyTxnType;
  /** Signed: earn is positive, redeem and expire negative, adjust either. */
  points: number;
  orderId?: string | null;
  description?: string | null;
  orderTotalCents?: number | null;
  discountCents?: number | null;
  actorId?: string | null;
}

export interface LoyaltyBalance {
  programId: string;
  points: number;
  lifetimePoints: number;
  tier: string;
}

export interface LoyaltyOrderTxn {
  customerId: string;
  type: LoyaltyTxnType;
  points: number;
  description: string | null;
}

/** The highest tier whose threshold the lifetime total has reached; 'standard' below the first. */
export function tierFor(tiers: LoyaltyTier[], lifetimePoints: number): LoyaltyTier | null {
  return tiers.reduce<LoyaltyTier | null>(
    (best, t) => (lifetimePoints >= t.minPoints && (!best || t.minPoints >= best.minPoints) ? t : best),
    null
  );
}

/** Parses the tiers column (JSONB on Postgres, JSON text on SQLite) defensively. */
export function parseTiers(raw: unknown): LoyaltyTier[] {
  let value = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  return value
    .filter((t): t is LoyaltyTier => !!t && typeof t.name === 'string' && Number.isFinite(Number(t.minPoints)))
    .map((t) => ({ name: t.name, minPoints: Number(t.minPoints), multiplier: Number(t.multiplier ?? 1) }));
}

/**
 * The balance after a change. Refuses to take an account below zero, which is what makes a redeem
 * "cannot exceed balance" hold under concurrency (the caller holds the row lock).
 */
export function planLoyaltyChange(
  program: Pick<LoyaltyProgram, 'tiers'>,
  current: { points: number; lifetimePoints: number },
  change: Pick<LoyaltyPointsChange, 'type' | 'points'>
): { points: number; lifetimePoints: number; tier: string } {
  if (!Number.isInteger(change.points) || change.points === 0) {
    throw new ValidationError('Loyalty points must be a non-zero whole number');
  }
  const signOk =
    change.type === 'adjust' || (change.type === 'earn' ? change.points > 0 : change.points < 0);
  if (!signOk) throw new ValidationError(`A loyalty ${change.type} has the wrong sign`);

  const points = current.points + change.points;
  if (points < 0) throw new ConflictError('Not enough loyalty points', 'LOYALTY_INSUFFICIENT_POINTS');
  const lifetimePoints = current.lifetimePoints + (change.type === 'earn' ? change.points : 0);
  return { points, lifetimePoints, tier: tierFor(program.tiers, lifetimePoints)?.name ?? 'standard' };
}

/** The webhook event a change raises, if any. */
export function loyaltyEventFor(type: LoyaltyTxnType): 'loyalty.earned' | 'loyalty.redeemed' | null {
  if (type === 'earn') return 'loyalty.earned';
  if (type === 'redeem') return 'loyalty.redeemed';
  return null;
}

type Row = Record<string, unknown>;

export const LOYALTY_PROGRAM_SELECT =
  'SELECT id, name, description, points_per_dollar, points_redemption_rate, min_points_redemption, tiers, is_active FROM loyalty_programs';

/** Both adapters' program rows: numerics may arrive as strings (pg DECIMAL) or REAL. */
export function toLoyaltyProgram(r: Row): LoyaltyProgram {
  return {
    id: String(r.id),
    name: String(r.name),
    description: (r.description as string | null) ?? null,
    pointsPerDollar: Number(r.points_per_dollar),
    pointsRedemptionRate: Number(r.points_redemption_rate),
    minPointsRedemption: Number(r.min_points_redemption),
    tiers: parseTiers(r.tiers),
    isActive: Boolean(Number(r.is_active)),
  };
}

export function toLoyaltyAccount(r: Row): LoyaltyAccount {
  return {
    customerId: String(r.customer_id),
    programId: String(r.program_id),
    points: Number(r.current_points),
    lifetimePoints: Number(r.lifetime_points),
    tier: String(r.current_tier ?? 'standard'),
    lastEarnAt: r.last_earn_ms == null ? null : Number(r.last_earn_ms),
  };
}

export function toLoyaltyOrderTxn(r: Row): LoyaltyOrderTxn {
  return {
    customerId: String(r.customer_id),
    type: r.transaction_type as LoyaltyTxnType,
    points: Number(r.points),
    description: (r.description as string | null) ?? null,
  };
}

export function loyaltyEventPayload(change: LoyaltyPointsChange, balance: LoyaltyBalance) {
  return {
    customerId: change.customerId,
    orderId: change.orderId ?? null,
    points: Math.abs(change.points),
    discountCents: change.discountCents ?? null,
    balance: balance.points,
    tier: balance.tier,
  };
}

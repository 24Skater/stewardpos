import type { DatabaseAdapter } from '../services/database';

/**
 * Loyalty is a port with three adapters, chosen by `providers.loyalty` (internal | external | off):
 * internal keeps a points ledger here, external only remembers the customer's id in another system
 * (it never writes points), off is a refusal. Unconfigured means unavailable, never a fake success.
 */
export type LoyaltyMode = 'internal' | 'external' | 'off';

export interface LoyaltyLookup {
  mode: LoyaltyMode;
  /** False when the customer cannot earn or redeem here (off, external, or no program yet). */
  enabled: boolean;
  points: number;
  lifetimePoints: number;
  tier: string | null;
  /** Points that are worth $1; null when there is no internal program. */
  redemptionRate: number | null;
  minPointsRedemption: number | null;
  externalId: string | null;
}

export interface LoyaltySale {
  orderId: string;
  customerId: string;
  /** Sales net of discounts, excluding tax, tip and gift cards sold, in cents. */
  netSalesCents: number;
  actorId?: string | null;
}

export interface LoyaltyRefund {
  orderId: string;
  /** What this refund returns, and what the order was in total, both in cents. */
  refundCents: number;
  orderTotalCents: number;
  /** Makes the reversal idempotent per refund. */
  refundId: string;
}

export interface LoyaltyPort {
  readonly mode: LoyaltyMode;
  lookup(customerId: string): Promise<LoyaltyLookup>;
  /** What `points` are worth in cents, with every check redeem makes but no write. */
  quote(customerId: string, points: number): Promise<number>;
  /** Debits the points and returns the discount in cents. Throws if they exceed the balance. */
  redeem(
    customerId: string,
    points: number,
    sale: { orderId: string; actorId?: string | null; orderTotalCents?: number }
  ): Promise<number>;
  /** Credits points for a sale and returns how many (0 when none are due). */
  earn(sale: LoyaltySale): Promise<number>;
  /** Takes back earned points in proportion to a refund and returns how many. */
  reverse(refund: LoyaltyRefund): Promise<number>;
}

/** The database calls loyalty makes, so adapters can be stubbed. */
export type LoyaltyStore = Pick<
  DatabaseAdapter,
  | 'getLoyaltyProgram'
  | 'getLoyaltyAccount'
  | 'applyLoyaltyPoints'
  | 'getLoyaltyOrderTransactions'
  | 'getExternalLoyaltyId'
  | 'getCustomerById'
>;

import { ForbiddenError } from '../utils/errors';
import type { LoyaltyLookup, LoyaltyMode, LoyaltyPort } from './LoyaltyPort';

export const EMPTY_LOOKUP: LoyaltyLookup = {
  mode: 'off',
  enabled: false,
  points: 0,
  lifetimePoints: 0,
  tier: null,
  redemptionRate: null,
  minPointsRedemption: null,
  externalId: null,
};

/** Loyalty switched off, or an external system that owns the points: earning is a no-op, redeeming is refused. */
export class OffLoyalty implements LoyaltyPort {
  readonly mode: LoyaltyMode = 'off';
  protected readonly refusal: string = 'Loyalty is not enabled for this store';

  async lookup(_customerId?: string): Promise<LoyaltyLookup> {
    return EMPTY_LOOKUP;
  }

  async quote(): Promise<number> {
    throw new ForbiddenError(this.refusal);
  }

  async redeem(): Promise<number> {
    throw new ForbiddenError(this.refusal);
  }

  async earn(): Promise<number> {
    return 0;
  }

  async reverse(): Promise<number> {
    return 0;
  }
}

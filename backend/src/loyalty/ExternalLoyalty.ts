import type { LoyaltyLookup, LoyaltyMode, LoyaltyStore } from './LoyaltyPort';
import { EMPTY_LOOKUP, OffLoyalty } from './OffLoyalty';

/**
 * Points live in another system. This only reads the customer's id there (`customers.external_loyalty_id`)
 * so the screens can show it; nothing is earned, redeemed or written to loyalty_transactions here.
 * shortcut: no call to the outside system, wire one in when a provider is chosen.
 */
export class ExternalLoyalty extends OffLoyalty {
  readonly mode: LoyaltyMode = 'external';
  protected readonly refusal: string = 'Points are managed by an external loyalty system';

  constructor(private readonly store: Pick<LoyaltyStore, 'getExternalLoyaltyId'>) {
    super();
  }

  async lookup(customerId: string): Promise<LoyaltyLookup> {
    return { ...EMPTY_LOOKUP, mode: 'external', externalId: await this.store.getExternalLoyaltyId(customerId) };
  }
}

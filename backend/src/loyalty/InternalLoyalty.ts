import { NotFoundError, ValidationError } from '../utils/errors';
import type { LoyaltyLookup, LoyaltyMode, LoyaltyPort, LoyaltyRefund, LoyaltySale, LoyaltyStore } from './LoyaltyPort';
import { EMPTY_LOOKUP } from './OffLoyalty';

/** Description prefix of the adjust row a refund writes; the refund id after it makes a retry a no-op. */
const RETURN_PREFIX = 'return:';

/** Points ledger in `loyalty_transactions`; the balance is `customer_loyalty.current_points`. */
export class InternalLoyalty implements LoyaltyPort {
  readonly mode: LoyaltyMode = 'internal';

  constructor(private readonly store: LoyaltyStore) {}

  private async requireProgram() {
    const program = await this.store.getLoyaltyProgram();
    if (!program) throw new ValidationError('No loyalty program is set up');
    return program;
  }

  async lookup(customerId: string): Promise<LoyaltyLookup> {
    const program = await this.store.getLoyaltyProgram();
    if (!program) return { ...EMPTY_LOOKUP, mode: 'internal' };
    const account = await this.store.getLoyaltyAccount(customerId);
    return {
      mode: 'internal',
      enabled: true,
      points: account?.points ?? 0,
      lifetimePoints: account?.lifetimePoints ?? 0,
      tier: account?.tier ?? 'standard',
      redemptionRate: program.pointsRedemptionRate,
      minPointsRedemption: program.minPointsRedemption,
      externalId: null,
    };
  }

  async quote(customerId: string, points: number): Promise<number> {
    if (!Number.isInteger(points) || points < 1) throw new ValidationError('Points to redeem must be a whole number');
    if (!(await this.store.getCustomerById(customerId))) throw new NotFoundError('Customer');
    const program = await this.requireProgram();
    if (points < program.minPointsRedemption) {
      throw new ValidationError(`The minimum redemption is ${program.minPointsRedemption} points`);
    }
    const balance = (await this.store.getLoyaltyAccount(customerId))?.points ?? 0;
    if (points > balance) throw new ValidationError('Not enough loyalty points');
    if (program.pointsRedemptionRate <= 0) throw new ValidationError('The loyalty program has no redemption rate');
    const cents = Math.floor((points * 100) / program.pointsRedemptionRate);
    if (cents < 1) throw new ValidationError('Those points are not worth a cent');
    return cents;
  }

  async redeem(
    customerId: string,
    points: number,
    sale: { orderId: string; actorId?: string | null; orderTotalCents?: number }
  ): Promise<number> {
    const cents = await this.quote(customerId, points);
    // The debit itself refuses to go below zero under the account lock, so a race cannot overspend.
    await this.store.applyLoyaltyPoints({
      customerId,
      type: 'redeem',
      points: -points,
      orderId: sale.orderId,
      description: 'Redeemed at checkout',
      orderTotalCents: sale.orderTotalCents ?? null,
      discountCents: cents,
      actorId: sale.actorId ?? null,
    });
    return cents;
  }

  async earn(sale: LoyaltySale): Promise<number> {
    const program = await this.store.getLoyaltyProgram();
    if (!program || sale.netSalesCents < 1) return 0;
    const existing = await this.store.getLoyaltyOrderTransactions(sale.orderId);
    if (existing.some((t) => t.type === 'earn')) return 0;
    const account = await this.store.getLoyaltyAccount(sale.customerId);
    const multiplier = program.tiers.find((t) => t.name === account?.tier)?.multiplier ?? 1;
    // The epsilon keeps 1.1 * 10 style products from landing a hair under a whole point.
    const points = Math.floor((sale.netSalesCents * program.pointsPerDollar * multiplier) / 100 + 1e-9);
    if (points < 1) return 0;
    await this.store.applyLoyaltyPoints({
      customerId: sale.customerId,
      type: 'earn',
      points,
      orderId: sale.orderId,
      description: 'Earned on sale',
      orderTotalCents: sale.netSalesCents,
      actorId: sale.actorId ?? null,
    });
    return points;
  }

  async reverse(refund: LoyaltyRefund): Promise<number> {
    if (refund.refundCents < 1 || refund.orderTotalCents < 1) return 0;
    const txns = await this.store.getLoyaltyOrderTransactions(refund.orderId);
    const tag = `${RETURN_PREFIX}${refund.refundId}`;
    const earned = txns.filter((t) => t.type === 'earn').reduce((sum, t) => sum + t.points, 0);
    if (earned < 1 || txns.some((t) => t.description === tag)) return 0;
    const reversed = txns
      .filter((t) => t.type === 'adjust' && t.description?.startsWith(RETURN_PREFIX))
      .reduce((sum, t) => sum - t.points, 0);
    const share = Math.round((earned * Math.min(refund.refundCents, refund.orderTotalCents)) / refund.orderTotalCents);
    const customerId = txns.find((t) => t.type === 'earn')?.customerId as string;
    // Never below zero: points the customer already spent are not clawed back from the next sale.
    const balance = (await this.store.getLoyaltyAccount(customerId))?.points ?? 0;
    const take = Math.min(share, earned - reversed, balance);
    if (take < 1) return 0;
    await this.store.applyLoyaltyPoints({ customerId, type: 'adjust', points: -take, orderId: refund.orderId, description: tag });
    return take;
  }
}

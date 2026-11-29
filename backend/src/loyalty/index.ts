import { z } from 'zod';
import db from '../services/database';
import { isFeatureOn, providerFor, type FeatureSettings } from '../services/features';
import logger from '../utils/logger';
import { ExternalLoyalty } from './ExternalLoyalty';
import { InternalLoyalty } from './InternalLoyalty';
import type { LoyaltyPort, LoyaltyStore } from './LoyaltyPort';
import { OffLoyalty } from './OffLoyalty';

export type { LoyaltyPort } from './LoyaltyPort';

/** How often the server sweeps for expired points. */
export const LOYALTY_EXPIRY_SWEEP_MS = 24 * 60 * 60 * 1000;

/** What a register says about loyalty on a cart: who, and how many points to spend. Pricing decides what they are worth. */
export const loyaltyRequestSchema = z
  .object({
    customerId: z.string().min(1),
    redeemPoints: z.number().int().min(1).optional(),
  })
  .strict();
export type LoyaltyRequest = z.infer<typeof loyaltyRequestSchema>;

/**
 * Store setting `config.loyaltyPointsExpireMonths`: an account that has earned nothing for this many
 * months loses its balance. Absent or null means points never expire. Expiry rules differ by place:
 * check your local rules before turning it on.
 */
export const loyaltyConfigSchema = z.object({
  loyaltyPointsExpireMonths: z.number().int().min(1).max(120).nullable().optional(),
});

type LoyaltySettings = FeatureSettings & { config?: { loyaltyPointsExpireMonths?: number | null } | null };

export function loyaltyFor(settings: FeatureSettings | null | undefined, store: LoyaltyStore): LoyaltyPort {
  if (!isFeatureOn(settings, 'loyalty')) return new OffLoyalty();
  switch (providerFor(settings, 'loyalty')) {
    case 'internal':
      return new InternalLoyalty(store);
    case 'external':
      return new ExternalLoyalty(store);
    default:
      return new OffLoyalty();
  }
}

/** The port for the store's current settings. */
export async function currentLoyalty(): Promise<LoyaltyPort> {
  const adapter = db.getAdapter();
  return loyaltyFor((await adapter.getSettings()) as LoyaltySettings | null, adapter);
}

/**
 * After the sale is saved: spend the redeemed points, log the discount, then earn on what was paid.
 *
 * Never throws. The order is already committed and the customer has paid, so a failure here is logged
 * loudly for follow-up rather than failing the request; redeem was checked against the balance while
 * pricing, so it can only fail here if another sale spent the same points in between.
 */
export async function settleLoyaltySale(input: {
  orderId: string;
  request: LoyaltyRequest;
  discountCents: number;
  netSalesCents: number;
  orderTotalCents: number;
  actorId?: string | null;
}): Promise<{ earned: number; redeemed: number }> {
  const result = { earned: 0, redeemed: 0 };
  const { orderId, request } = input;
  try {
    const port = await currentLoyalty();
    if (request.redeemPoints) {
      await port.redeem(request.customerId, request.redeemPoints, {
        orderId,
        actorId: input.actorId,
        orderTotalCents: input.orderTotalCents,
      });
      result.redeemed = request.redeemPoints;
      await db.getAdapter().logDiscountUsage({
        orderId,
        discountSource: 'loyalty',
        discountName: 'Loyalty points',
        discountType: 'fixed',
        discountValue: input.discountCents / 100,
        discountAmount: input.discountCents / 100,
        customerId: request.customerId,
        appliedBy: input.actorId ?? undefined,
      });
    }
  } catch (error) {
    logger.error(`Loyalty redemption for order ${orderId} was priced but not debited:`, error);
  }
  try {
    const port = await currentLoyalty();
    result.earned = await port.earn({
      orderId,
      customerId: request.customerId,
      netSalesCents: input.netSalesCents,
      actorId: input.actorId,
    });
  } catch (error) {
    logger.error(`Loyalty earn for order ${orderId} failed:`, error);
  }
  return result;
}

/** After a refund is processed: take back earned points in proportion. Never throws. */
export async function reverseLoyaltyForRefund(input: {
  orderId: string;
  refundId: string;
  refundCents: number;
}): Promise<number> {
  try {
    const port = await currentLoyalty();
    if (port.mode !== 'internal') return 0;
    const order = await db.getAdapter().getOrderById(input.orderId);
    if (!order) return 0;
    return await port.reverse({ ...input, orderTotalCents: Math.round(Number(order.total ?? 0) * 100) });
  } catch (error) {
    logger.error(`Loyalty reversal for order ${input.orderId} failed:`, error);
    return 0;
  }
}

/**
 * Daily sweep: expires the whole balance of accounts idle past `loyaltyPointsExpireMonths`.
 * shortcut: inactivity expiry on the whole balance, not per-batch (FIFO) expiry, upgrade if points
 * need their own expiry dates.
 */
export async function expireLoyaltyPoints(now: number = Date.now()): Promise<number> {
  const adapter = db.getAdapter();
  const settings = (await adapter.getSettings()) as LoyaltySettings | null;
  const months = settings?.config?.loyaltyPointsExpireMonths;
  if (!months || providerFor(settings, 'loyalty') !== 'internal' || !isFeatureOn(settings, 'loyalty')) return 0;
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - months);
  let expired = 0;
  for (const account of await adapter.listIdleLoyaltyAccounts(cutoff.getTime())) {
    try {
      await adapter.applyLoyaltyPoints({
        customerId: account.customerId,
        type: 'expire',
        points: -account.points,
        description: `Expired after ${months} months without earning`,
      });
      expired += 1;
    } catch (error) {
      // A concurrent redeem can leave less than we read; the next sweep picks the account up again.
      logger.warn(`Could not expire loyalty points for customer ${account.customerId}:`, error);
    }
  }
  return expired;
}

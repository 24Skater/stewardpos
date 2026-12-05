import db from './database';
import { toCents, toDollars, type PricedLine } from './pricing';
import type { ValidatedDiscount } from './discountPricing';
import type { BenefitUse, PlanBenefits } from '../adapters/db/memberships';
import { ValidationError } from '../utils/errors';

/**
 * What an active membership gives at the register (T-37): a percentage off, free items up to a limit
 * per period, and prepaid credit spent as a tender. Only an `active` subscription counts; paused,
 * cancelled and past-due members get nothing. Pricing reads these; the order transaction records the use.
 */

/** Customer ids are uuids (Postgres) or 32 hex digits (SQLite); anything else is not looked up. */
export const CUSTOMER_ID_PATTERN = /^[0-9a-f-]{32,36}$/i;

export interface ActiveMembership {
  subscriptionId: string;
  planName: string;
  periodStart: string;
  benefits: PlanBenefits;
  /** Free units already taken this period, by product id. */
  used: Map<string, number>;
}

export interface MembershipDiscounts {
  discounts: ValidatedDiscount[];
  totalCents: number;
  freeUse: BenefitUse[];
}

/** The customer's active membership, or null. The newest active subscription wins when there are several. */
export async function activeMembershipFor(customerId: string): Promise<ActiveMembership | null> {
  if (!CUSTOMER_ID_PATTERN.test(customerId)) return null;
  const adapter = db.getAdapter();
  const [sub] = await adapter.listSubscriptions({ customerId, status: 'active' });
  if (!sub) return null;
  const usage = await adapter.listBenefitUsage(sub.id, sub.currentPeriodStart);
  return {
    subscriptionId: sub.id,
    planName: sub.planName,
    periodStart: sub.currentPeriodStart,
    benefits: sub.benefits,
    used: new Map(usage.map((u) => [u.productId, u.qty])),
  };
}

/**
 * The member discounts for a cart, in cents. Free items come first (a free item is worth its full line
 * price), then `discountBps` applies to what is left after them and after the other discounts, all before tax.
 * `discountableCents` is the cart subtotal less gift cards sold and the discounts already applied.
 */
export function membershipDiscounts(m: ActiveMembership, items: PricedLine[], discountableCents: number): MembershipDiscounts {
  const discounts: ValidatedDiscount[] = [];
  const freeUse: BenefitUse[] = [];
  let remaining = Math.max(0, discountableCents);
  let freeCents = 0;

  for (const rule of m.benefits.freeItems ?? []) {
    let left = rule.perPeriod - (m.used.get(rule.productId) ?? 0);
    let taken = 0;
    for (const item of items.filter((line) => line.productId === rule.productId)) {
      const unit = toCents(item.unitPrice);
      const qty = Math.min(item.quantity, left, unit > 0 ? Math.floor(remaining / unit) : 0);
      if (qty <= 0) continue;
      taken += qty;
      left -= qty;
      remaining -= qty * unit;
      freeCents += qty * unit;
    }
    if (taken > 0) {
      freeUse.push({ subscriptionId: m.subscriptionId, periodStart: m.periodStart, productId: rule.productId, qty: taken, limit: rule.perPeriod });
    }
  }
  if (freeCents > 0) {
    discounts.push(entry(`${m.planName} free items`, 'fixed', toDollars(freeCents), freeCents));
  }

  const bps = m.benefits.discountBps ?? 0;
  const bpsCents = Math.round((remaining * bps) / 10_000);
  if (bpsCents > 0) {
    discounts.push(entry(`${m.planName} member discount`, 'percentage', bps / 100, bpsCents));
  }
  return { discounts, totalCents: freeCents + bpsCents, freeUse };
}

function entry(name: string, type: 'fixed' | 'percentage', value: number, cents: number): ValidatedDiscount {
  return { source: 'membership', name, type, value, amount: toDollars(cents), requiresOverride: false };
}

/**
 * Points each `membership_credit` payment at the customer's active subscription (the client never
 * names one) and refuses it without an active membership. The ledger itself is checked in the order transaction.
 */
export async function bindMembershipCredit<T extends { method: string; reference?: string }>(
  payments: T[],
  customerId: string | undefined
): Promise<T[]> {
  if (!payments.some((p) => p.method === 'membership_credit')) return payments;
  const membership = customerId ? await activeMembershipFor(customerId) : null;
  if (!membership) throw new ValidationError('Membership credit needs a customer with an active membership');
  return payments.map((p) => (p.method === 'membership_credit' ? { ...p, reference: membership.subscriptionId } : p));
}

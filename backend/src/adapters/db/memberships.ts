import type { DbRow } from './types';
import type { NewInvoice, InvoiceDetail } from './invoices';

/**
 * Membership shapes both adapters share. Money is integer cents. Dates are the org's local calendar
 * dates as `YYYY-MM-DD`: the service decides what "today" is, the adapters only store and compare.
 */

export type PlanInterval = 'month' | 'quarter' | 'year';
export type SubscriptionStatus = 'active' | 'paused' | 'cancelled' | 'past_due';
export type SubscriptionEvent = 'subscription.renewed' | 'subscription.past_due' | 'subscription.cancelled';

/** Stored with the plan; the register applies them (services/membershipBenefits.ts). */
export interface PlanBenefits {
  discountBps?: number;
  freeItems?: Array<{ productId: string; perPeriod: number }>;
  prepaidCreditCents?: number;
}

export interface MembershipPlan {
  id: string;
  name: string;
  priceCents: number;
  interval: PlanInterval;
  benefits: PlanBenefits;
  active: boolean;
}

export interface NewMembershipPlan {
  name: string;
  priceCents: number;
  interval: PlanInterval;
  benefits: PlanBenefits;
  active: boolean;
}

export interface Subscription {
  id: string;
  customerId: string;
  customerName: string;
  customerEmail: string | null;
  customerPhone: string | null;
  planId: string;
  planName: string;
  priceCents: number;
  interval: PlanInterval;
  status: SubscriptionStatus;
  currentPeriodStart: string;
  nextRenewalAt: string;
  benefits: PlanBenefits;
  paymentMode: 'manual' | 'card';
  /** Processor references only (`cus_...`, `pm_...`); never card data. */
  cardCustomerRef: string | null;
  cardPaymentMethodRef: string | null;
  lastReminder: string | null;
  /** The invoice of the newest renewal, and whether it is paid in full. */
  latestInvoiceId: string | null;
  latestInvoicePaid: boolean;
}

export interface NewSubscription {
  customerId: string;
  planId: string;
  /** The first period starts, and is billed, on this date. */
  startDate: string;
}

/** A null payment method returns the subscription to manual payment. */
export interface SubscriptionCard {
  customerRef: string | null;
  paymentMethodRef: string | null;
}

export interface SubscriptionFilter {
  customerId?: string;
  status?: SubscriptionStatus;
}

export interface SubscriptionStatusChange {
  /** The change applies only if the subscription is in one of these; otherwise nothing happens. */
  from: SubscriptionStatus[];
  to: SubscriptionStatus;
  nextRenewalAt?: string;
  event?: SubscriptionEvent;
}

/** One due period: the renewal row, its invoice and the move to the next period commit together. */
export interface SubscriptionRenewal {
  subscriptionId: string;
  periodStart: string;
  nextRenewalAt: string;
  invoice: NewInvoice;
}

/** Free items taken on a sale, recorded inside the order transaction against the subscription period. */
export interface BenefitUse {
  subscriptionId: string;
  periodStart: string;
  productId: string;
  qty: number;
  /** The plan's `perPeriod`: the most that may ever be recorded for this product and period. */
  limit: number;
}

/** What the credit-paid part of a sale can still take back: the credit paid and the credit already refunded. */
export interface CreditRefundRoom {
  subscriptionId: string;
  paidCents: number;
  refundedCents: number;
}

export interface BenefitRestoreResult {
  /** Free units the return gave back to the subscription's current period. */
  restoredUnits: number;
  /** Credit put back on the ledger, in cents. */
  creditCents: number;
}

interface RestoredUse {
  subscriptionId: string;
  periodStart: string;
  productId: string;
  qty: number;
}

/**
 * The free units a return gives back, per product: what the return took back, limited to the units the
 * sale got free and not already claimed by an earlier return of the same sale.
 */
export function planBenefitRestore(
  uses: BenefitUse[],
  returnedByProduct: Map<string, number>,
  claimedByProduct: Map<string, number>
): RestoredUse[] {
  const out: RestoredUse[] = [];
  for (const use of uses) {
    const room = use.qty - (claimedByProduct.get(use.productId) ?? 0);
    const qty = Math.min(returnedByProduct.get(use.productId) ?? 0, room);
    if (qty > 0) out.push({ subscriptionId: use.subscriptionId, periodStart: use.periodStart, productId: use.productId, qty });
  }
  return out;
}

/** Sums the stored `benefits_restored` entries of earlier returns by product. */
export function sumClaimed(rows: RestoredUse[][]): Map<string, number> {
  const m = new Map<string, number>();
  for (const entry of rows.flat()) m.set(entry.productId, (m.get(entry.productId) ?? 0) + entry.qty);
  return m;
}

/** Credit to put back for a refund: its share of the credit paid, never more than the credit still unrefunded. */
export function creditRefundCents(room: CreditRefundRoom, refundCents: number, orderTotalCents: number): number {
  if (orderTotalCents <= 0) return 0;
  const share = Math.floor((room.paidCents * Math.min(refundCents, orderTotalCents)) / orderTotalCents);
  return Math.max(0, Math.min(share, room.paidCents - room.refundedCents));
}

export interface RenewedSubscription {
  invoice: InvoiceDetail;
  subscription: Subscription;
}

export const PLAN_SELECT = `SELECT id, name, price_cents, "interval", CAST(benefits AS TEXT) AS benefits, active FROM membership_plans`;

/** Dialect-neutral (CAST, not ::text) so both adapters read the same shape. */
export const SUBSCRIPTION_SELECT = `SELECT s.id, s.customer_id, c.name AS customer_name, c.email AS customer_email,
  c.phone AS customer_phone, s.plan_id, p.name AS plan_name, p.price_cents, p."interval", s.status,
  CAST(s.current_period_start AS TEXT) AS current_period_start, CAST(s.next_renewal_at AS TEXT) AS next_renewal_at,
  CAST(p.benefits AS TEXT) AS benefits, s.payment_mode, s.stripe_customer_ref, s.card_token_ref, s.last_reminder, r.invoice_id AS latest_invoice_id, (i.status = 'paid') AS latest_invoice_paid
  FROM subscriptions s
  JOIN membership_plans p ON p.id = s.plan_id
  JOIN customers c ON c.id = s.customer_id
  LEFT JOIN subscription_renewals r ON r.id = (
    SELECT id FROM subscription_renewals WHERE subscription_id = s.id ORDER BY period_start DESC LIMIT 1)
  LEFT JOIN invoices i ON i.id = r.invoice_id`;

export function planFromRow(r: DbRow): MembershipPlan {
  return {
    id: String(r.id),
    name: r.name,
    priceCents: Number(r.price_cents),
    interval: r.interval,
    benefits: JSON.parse(r.benefits),
    active: r.active === true || r.active === 1,
  };
}

export function subscriptionFromRow(r: DbRow): Subscription {
  return {
    id: String(r.id),
    customerId: String(r.customer_id),
    customerName: r.customer_name,
    customerEmail: r.customer_email ?? null,
    customerPhone: r.customer_phone ?? null,
    planId: String(r.plan_id),
    planName: r.plan_name,
    priceCents: Number(r.price_cents),
    interval: r.interval,
    status: r.status,
    currentPeriodStart: String(r.current_period_start),
    nextRenewalAt: String(r.next_renewal_at),
    benefits: JSON.parse(r.benefits),
    paymentMode: r.payment_mode,
    cardCustomerRef: r.stripe_customer_ref ?? null,
    cardPaymentMethodRef: r.card_token_ref ?? null,
    lastReminder: r.last_reminder ?? null,
    latestInvoiceId: r.latest_invoice_id ?? null,
    latestInvoicePaid: r.latest_invoice_paid === true || r.latest_invoice_paid === 1,
  };
}

/** What the `subscription.*` events carry. */
export function subscriptionEventPayload(s: Subscription, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: s.id,
    customerId: s.customerId,
    planId: s.planId,
    status: s.status,
    currentPeriodStart: s.currentPeriodStart,
    nextRenewalAt: s.nextRenewalAt,
    ...extra,
  };
}

import db from './database';
import logger from '../utils/logger';
import { audit } from './audit';
import { sendEmail } from './email';
import { isFeatureOn } from './features';
import { chargeLatestRenewal } from './membershipCards';
import { addDays, recordPayment, storeToday } from './invoices';
import { toDollars } from './pricing';
import { sendSms } from './sms';
import { renderTemplate } from './templates';
import type { AuthRequest } from '../api/middleware/auth';
import type {
  MembershipPlan,
  PlanInterval,
  Subscription,
  SubscriptionStatusChange,
} from '../adapters/db/memberships';
import type { InvoicePaymentMethod } from '../adapters/db/invoices';
import { ConflictError, NotFoundError, ValidationError } from '../utils/errors';

/**
 * Each period the job raises an invoice. A manual member pays it through `recordPayment` (T-23); a card-mode
 * member is charged right after, and a declined or unreachable card just leaves the invoice for dunning.
 *
 * Every date is the org's own calendar date (`storeToday`, from settings.timezone), so a renewal,
 * the -3 / 0 / +3 / +7 day messages and the move to past_due all land on the customer's local day.
 * The job runs inside one org's context (`forEachOrg`) and never reads across orgs.
 */

/** Hourly: the dunning steps are whole days, and every step is idempotent. */
export const MEMBERSHIP_RENEWAL_SWEEP_MS = 60 * 60 * 1000;

const MONTHS: Record<PlanInterval, number> = { month: 1, quarter: 3, year: 12 };
/** Reminders before the renewal day (the first) and after it; `PAST_DUE_AFTER_DAYS` is the last. */
const REMINDER_DAYS_BEFORE = 3;
const REMINDER_DAYS_AFTER = 3;
const PAST_DUE_AFTER_DAYS = 7;

const parts = (date: string): [number, number, number] => {
  const [y, m, d] = date.split('-').map(Number);
  return [y, m, d];
};
const utcDay = (date: string): number => {
  const [y, m, d] = parts(date);
  return Date.UTC(y, m - 1, d);
};

/** Whole days from `from` to `to` (negative when `to` is earlier). Both are `YYYY-MM-DD`. */
export function daysBetween(from: string, to: string): number {
  return Math.round((utcDay(to) - utcDay(from)) / 86_400_000);
}

/**
 * The date one interval after `date`, clamped to the end of a shorter month (Jan 31 + 1 month = Feb 28).
 * shortcut: each period steps from the last one, so a 31st drifts to the 28th after February and stays;
 * upgrade by anchoring on the first period start if that matters.
 */
export function addInterval(date: string, interval: PlanInterval): string {
  const [y, m, d] = parts(date);
  const target = new Date(Date.UTC(y, m - 1 + MONTHS[interval], 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}

const maxDate = (a: string, b: string): string => (a > b ? a : b);

/** Best effort and once per key: the subscription is already billed, so a failed message is only logged. */
async function remind(sub: Subscription, periodDate: string, offset: number): Promise<void> {
  const adapter = db.getAdapter();
  if (!(await adapter.claimSubscriptionReminder(sub.id, `${periodDate}:${offset}`))) return;
  try {
    const vars = { memberName: sub.customerName, planName: sub.planName, renewalDate: periodDate };
    if (sub.customerEmail) {
      const rendered = await renderTemplate('membership_reminder', 'email', vars);
      if (rendered.enabled) {
        await sendEmail({ to: sub.customerEmail, subject: rendered.subject, template: 'membership_reminder', text: rendered.text, html: rendered.html });
      }
    } else if (sub.customerPhone && isFeatureOn(await adapter.getSettings(), 'sms')) {
      const rendered = await renderTemplate('membership_reminder', 'sms', vars);
      if (rendered.enabled) await sendSms(sub.customerPhone, rendered.text, 'membership_reminder');
    }
  } catch (error) {
    logger.error(`Could not send the membership reminder for subscription ${sub.id}`, error);
  }
}

/**
 * Raises the invoice for the period starting `sub.nextRenewalAt` and moves the subscription to the next
 * one, atomically. Null when another run (or a pause or cancel) got there first.
 */
async function renewOne(sub: Subscription, today: string, nowMs: number): Promise<Subscription | null> {
  const periodStart = sub.nextRenewalAt;
  const renewed = await db.getAdapter().renewSubscription({
    subscriptionId: sub.id,
    periodStart,
    nextRenewalAt: addInterval(periodStart, sub.interval),
    invoice: {
      source: {
        kind: 'lines',
        customerId: sub.customerId,
        lines: [
          { description: `${sub.planName} membership, from ${periodStart}`, quantity: 1, unitPriceCents: sub.priceCents, lineTotalCents: sub.priceCents },
        ],
        subtotalCents: sub.priceCents,
        taxCents: 0,
        totalCents: sub.priceCents,
      },
      status: 'sent',
      issueDate: today,
      // Due when the dunning ends, so the invoice is never overdue before the member is past due.
      dueDate: maxDate(today, addDays(periodStart, PAST_DUE_AFTER_DAYS)),
      notes: null,
      actorId: null,
      nowMs,
    },
  });
  if (!renewed) return null;
  await remind(renewed.subscription, periodStart, 0);
  return renewed.subscription;
}

/** A past-due member whose renewal invoice is now paid is active again; a lapsed date restarts today. */
async function reactivateIfPaid(sub: Subscription, today: string): Promise<Subscription> {
  if (sub.status !== 'past_due' || !sub.latestInvoicePaid) return sub;
  const change: SubscriptionStatusChange = {
    from: ['past_due'],
    to: 'active',
    nextRenewalAt: maxDate(sub.nextRenewalAt, today),
  };
  return (await db.getAdapter().changeSubscriptionStatus(sub.id, change)) ?? sub;
}

async function dun(sub: Subscription, today: string): Promise<'pastDue' | 'reminded' | null> {
  const since = daysBetween(sub.currentPeriodStart, today);
  if (since >= PAST_DUE_AFTER_DAYS) {
    await remind(sub, sub.currentPeriodStart, PAST_DUE_AFTER_DAYS);
    await db.getAdapter().changeSubscriptionStatus(sub.id, { from: ['active'], to: 'past_due', event: 'subscription.past_due' });
    return 'pastDue';
  }
  if (since >= REMINDER_DAYS_AFTER) {
    await remind(sub, sub.currentPeriodStart, REMINDER_DAYS_AFTER);
    return 'reminded';
  }
  return null;
}

export interface RenewalRun {
  renewed: number;
  reminded: number;
  pastDue: number;
}

/**
 * One pass for the current org. Safe to run any number of times: a period is billed once (unique key and
 * a locked re-check), and each reminder is claimed once. A paused or cancelled subscription is never touched.
 * shortcut: loads every active subscription each pass; page it when an org has thousands of members.
 */
export async function runRenewals(now: Date): Promise<RenewalRun> {
  const adapter = db.getAdapter();
  const today = await storeToday(now.getTime());
  const run: RenewalRun = { renewed: 0, reminded: 0, pastDue: 0 };

  for (const sub of await adapter.listSubscriptions({ status: 'past_due' })) await reactivateIfPaid(sub, today);

  for (const sub of await adapter.listSubscriptions({ status: 'active' })) {
    try {
      if (sub.nextRenewalAt <= today) {
        const renewed = await renewOne(sub, today, now.getTime());
        if (renewed) {
          run.renewed += 1;
          await chargeLatestRenewal(renewed);
        }
        continue;
      }
      let unpaid = sub.latestInvoiceId !== null && !sub.latestInvoicePaid;
      // Next pass retries a card that has not paid yet; the charge key is the same, so it cannot double-charge.
      if (unpaid && (await chargeLatestRenewal(sub))) unpaid = false;
      const outcome = unpaid ? await dun(sub, today) : null;
      if (outcome) run[outcome] += 1;
      const daysUntil = daysBetween(today, sub.nextRenewalAt);
      if (!outcome && !unpaid && daysUntil <= REMINDER_DAYS_BEFORE) {
        await remind(sub, sub.nextRenewalAt, -REMINDER_DAYS_BEFORE);
        run.reminded += 1;
      }
    } catch (error) {
      // One member failing must not stop the rest of the org's pass.
      logger.error(`Membership renewal failed for subscription ${sub.id}`, error);
    }
  }
  return run;
}

// ----- Admin operations -----

export async function createSubscription(
  req: AuthRequest,
  input: { customerId: string; planId: string; startDate?: string }
): Promise<Subscription> {
  const adapter = db.getAdapter();
  if (!(await adapter.getCustomerById(input.customerId))) throw new NotFoundError('Customer');
  const plan = await adapter.getMembershipPlan(input.planId);
  if (!plan) throw new NotFoundError('Membership plan');
  if (!plan.active) throw new ConflictError('This plan is not open to new members', 'PLAN_INACTIVE');
  const today = await storeToday();
  const startDate = input.startDate ?? today;
  if (startDate < today) throw new ValidationError('The start date cannot be in the past');
  const created = await adapter.createSubscription({ customerId: input.customerId, planId: input.planId, startDate });
  await audit(req, { action: 'create', entity: 'subscription', entityId: created.id, after: { customerId: created.customerId, planId: created.planId, startDate } });
  // Bill the first period now rather than at the next hourly pass.
  return startDate <= today ? ((await renewOne(created, today, Date.now())) ?? created) : created;
}

async function change(req: AuthRequest, id: string, change: SubscriptionStatusChange, refusal: string): Promise<Subscription> {
  const adapter = db.getAdapter();
  const before = await adapter.getSubscription(id);
  if (!before) throw new NotFoundError('Subscription');
  const after = await adapter.changeSubscriptionStatus(id, change);
  if (!after) throw new ConflictError(refusal, 'SUBSCRIPTION_STATE');
  await audit(req, { action: 'update', entity: 'subscription', entityId: id, before: { status: before.status }, after: { status: after.status } });
  return after;
}

export const pauseSubscription = (req: AuthRequest, id: string): Promise<Subscription> =>
  change(req, id, { from: ['active'], to: 'paused' }, 'Only an active subscription can be paused');

export const cancelSubscription = (req: AuthRequest, id: string): Promise<Subscription> =>
  change(req, id, { from: ['active', 'paused', 'past_due'], to: 'cancelled', event: 'subscription.cancelled' }, 'This subscription is already cancelled');

/** The weeks it was paused are not billed: a renewal date that passed while paused restarts today. */
export async function resumeSubscription(req: AuthRequest, id: string): Promise<Subscription> {
  const before = await db.getAdapter().getSubscription(id);
  if (!before) throw new NotFoundError('Subscription');
  const nextRenewalAt = maxDate(before.nextRenewalAt, await storeToday());
  return change(req, id, { from: ['paused'], to: 'active', nextRenewalAt }, 'Only a paused subscription can be resumed');
}

/** Records a payment on the newest renewal invoice (default: the whole balance) through `recordPayment`. */
export async function payLatestInvoice(
  req: AuthRequest,
  id: string,
  input: { method: InvoicePaymentMethod; amountCents?: number; reference?: string; tenderTypeId?: string }
): Promise<Subscription> {
  const adapter = db.getAdapter();
  const sub = await adapter.getSubscription(id);
  if (!sub) throw new NotFoundError('Subscription');
  if (!sub.latestInvoiceId) throw new ConflictError('This subscription has no renewal invoice yet', 'NO_RENEWAL_INVOICE');
  const invoice = await adapter.getInvoice(sub.latestInvoiceId);
  if (!invoice) throw new NotFoundError('Invoice');
  await recordPayment(req, invoice.id, {
    method: input.method,
    amountCents: input.amountCents ?? invoice.balanceCents,
    reference: input.reference,
    tenderTypeId: input.tenderTypeId,
  });
  const updated = (await adapter.getSubscription(id)) as Subscription;
  return reactivateIfPaid(updated, await storeToday());
}

// ----- Wire shapes: dollars, like invoices -----

export function planToWire(plan: MembershipPlan) {
  const { priceCents, ...rest } = plan;
  return { ...rest, price: toDollars(priceCents) };
}

export function subscriptionToWire(s: Subscription) {
  return {
    id: s.id,
    customerId: s.customerId,
    customerName: s.customerName,
    planId: s.planId,
    planName: s.planName,
    price: toDollars(s.priceCents),
    interval: s.interval,
    status: s.status,
    currentPeriodStart: s.currentPeriodStart,
    nextRenewalAt: s.nextRenewalAt,
    paymentMode: s.paymentMode,
    cardOnFile: s.cardPaymentMethodRef !== null,
    latestInvoiceId: s.latestInvoiceId,
    latestInvoicePaid: s.latestInvoicePaid,
  };
}

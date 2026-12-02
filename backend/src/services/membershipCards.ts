import db from './database';
import logger from '../utils/logger';
import { audit } from './audit';
import { recordPayment } from './invoices';
import { resolveRecurring } from '../recurring';
import type { AuthRequest } from '../api/middleware/auth';
import type { Subscription } from '../adapters/db/memberships';
import { ConflictError, NotFoundError, ValidationError } from '../utils/errors';

/**
 * Card-on-file renewals. The member's card goes from their browser to the processor; this side keeps
 * only references (`cus_...`, `pm_...`). A renewal is charged outside any database transaction with a
 * key fixed by subscription and period, so a retry cannot charge twice.
 */

export const RENEWAL_METADATA_KIND = 'membership_renewal';

/** No user is on the request when the job or a webhook records a payment; `api-key:` is the synthetic form audit labels by email. */
const SYSTEM_REQ = { headers: {}, user: { id: 'api-key:card-renewal', email: 'Card renewal' } } as unknown as AuthRequest;

export const renewalIdempotencyKey = (sub: Pick<Subscription, 'id' | 'currentPeriodStart'>): string =>
  `renewal:${sub.id}:${sub.currentPeriodStart}`;

/**
 * Records a processor payment on a renewal invoice once: a payment already carrying this reference, or an
 * invoice with nothing owing, is left alone (the job and the webhook may both report the same success).
 */
export async function recordRenewalPayment(invoiceId: string, paymentIntentId: string, amountCents: number): Promise<boolean> {
  const invoice = await db.getAdapter().getInvoice(invoiceId);
  if (!invoice || invoice.balanceCents <= 0 || invoice.payments.some((p) => p.reference === paymentIntentId)) return false;
  try {
    await recordPayment(SYSTEM_REQ, invoiceId, {
      method: 'card',
      amountCents: Math.min(amountCents, invoice.balanceCents),
      reference: paymentIntentId,
    });
    return true;
  } catch (error) {
    // Lost a race with the other reporter: the invoice was paid between our read and write.
    if (error instanceof ConflictError) return false;
    throw error;
  }
}

/** Charges the open renewal invoice of a card-mode subscription; true when it is now paid. */
export async function chargeLatestRenewal(sub: Subscription): Promise<boolean> {
  if (sub.paymentMode !== 'card' || !sub.cardCustomerRef || !sub.cardPaymentMethodRef) return false;
  if (!sub.latestInvoiceId || sub.latestInvoicePaid) return false;
  const invoice = await db.getAdapter().getInvoice(sub.latestInvoiceId);
  if (!invoice || invoice.balanceCents <= 0) return false;

  const recurring = await resolveRecurring();
  if (!recurring.enabled) {
    logger.warn(`Subscription ${sub.id} is set to card but Stripe is not configured; leaving the invoice for dunning`);
    return false;
  }
  const result = await recurring.charge(sub.cardCustomerRef, invoice.balanceCents, renewalIdempotencyKey(sub), {
    paymentMethodRef: sub.cardPaymentMethodRef,
    metadata: { kind: RENEWAL_METADATA_KIND, subscriptionId: sub.id, invoiceId: invoice.id },
  });
  if (result.status === 'succeeded' && result.paymentIntentId) {
    await recordRenewalPayment(invoice.id, result.paymentIntentId, invoice.balanceCents);
    return true;
  }
  logger.warn(`Card renewal for subscription ${sub.id} ${result.status}${result.failureReason ? `: ${result.failureReason}` : ''}`);
  return false;
}

async function activeSubscription(id: string): Promise<Subscription> {
  const sub = await db.getAdapter().getSubscription(id);
  if (!sub) throw new NotFoundError('Subscription');
  if (sub.status === 'cancelled') throw new ConflictError('This subscription is cancelled', 'SUBSCRIPTION_STATE');
  return sub;
}

/** Step 1 of switching to card: ensures a processor customer and returns a client secret for the browser. */
export async function beginCardSetup(req: AuthRequest, id: string): Promise<{ clientSecret: string }> {
  const sub = await activeSubscription(id);
  const recurring = await resolveRecurring();
  let customerRef = sub.cardCustomerRef;
  if (!customerRef) {
    customerRef = await recurring.createCustomer({ name: sub.customerName, email: sub.customerEmail, subscriptionId: sub.id });
    await db.getAdapter().setSubscriptionCard(id, { customerRef, paymentMethodRef: sub.cardPaymentMethodRef });
  }
  const { clientSecret } = await recurring.createSetupIntent(customerRef);
  await audit(req, { action: 'update', entity: 'subscription', entityId: id, after: { cardSetup: 'started' } });
  return { clientSecret };
}

/** Step 2: the confirmed setup token becomes the stored references and the subscription bills by card. */
export async function completeCardSetup(req: AuthRequest, id: string, setupToken: string): Promise<Subscription> {
  const sub = await activeSubscription(id);
  const recurring = await resolveRecurring();
  const card = await recurring.attachPaymentMethod(setupToken);
  // A token from another customer's setup must not become this member's card.
  if (sub.cardCustomerRef && sub.cardCustomerRef !== card.customerRef) {
    throw new ValidationError('That card setup belongs to a different customer');
  }
  const updated = await db.getAdapter().setSubscriptionCard(id, card);
  if (!updated) throw new ConflictError('This subscription is cancelled', 'SUBSCRIPTION_STATE');
  await audit(req, { action: 'update', entity: 'subscription', entityId: id, before: { paymentMode: sub.paymentMode }, after: { paymentMode: 'card' } });
  return updated;
}

/** Back to manual payment; the processor references stay only as the customer. */
export async function removeCard(req: AuthRequest, id: string): Promise<Subscription> {
  const sub = await activeSubscription(id);
  const updated = await db
    .getAdapter()
    .setSubscriptionCard(id, { customerRef: sub.cardCustomerRef, paymentMethodRef: null });
  if (!updated) throw new ConflictError('This subscription is cancelled', 'SUBSCRIPTION_STATE');
  await audit(req, { action: 'update', entity: 'subscription', entityId: id, before: { paymentMode: sub.paymentMode }, after: { paymentMode: 'manual' } });
  return updated;
}

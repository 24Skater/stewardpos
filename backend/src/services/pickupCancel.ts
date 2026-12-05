import { ConflictError, NotFoundError, UnprocessableEntityError } from '../utils/errors';
import logger from '../utils/logger';
import type { DatabaseAdapter } from './database';
import { resolveTerminal } from './terminalGateway';
import { recordChargeOutcome } from './paymentOutcome';
import { toCents } from './pricing';
import type { PaymentAttempt, CancelRefund } from '../adapters/db/types';
import type { TerminalPort } from '../terminal/TerminalPort';

export const CANCEL_IN_PROGRESS = 'CANCEL_IN_PROGRESS';
const CANCELLED_NOTE = 'Order cancelled';
const RECORDED_TENDERS = ['cash', 'card', 'zelle', 'other', 'custom'];

type Order = Record<string, unknown> & { id: string; paid?: boolean; externalPaidCents?: number | null; total?: number; payments?: unknown[] };
type Refunded = { method: string; cents: number; refundId?: string; status: string };
// A refund recorded against a custom payment type goes back to it, so its row carries the type's name.

export interface CancelOutcome {
  order: Order;
  /** True when the order was already cancelled: nothing was done and nothing was refunded. */
  alreadyCancelled: boolean;
  refund: CancelRefund;
  refundedCents: number;
}

/** The same key on every retry, so the processor pays one refund however often the cancel is repeated. */
const refundKey = (orderId: string, chargeId: string) => `pickup-cancel:${orderId}:${chargeId}`;

/** Sends exactly `cents` back to the charge and refuses an outcome that is not that amount. */
async function refundCard(terminal: TerminalPort, orderId: string, chargeId: string, cents: number): Promise<Refunded> {
  let result;
  try {
    result = await terminal.refundCharge({ chargeId, amount: cents, idempotencyKey: refundKey(orderId, chargeId) });
  } catch (error) {
    logger.error(`Card refund failed cancelling pickup order ${orderId}:`, error);
    throw new UnprocessableEntityError(error instanceof Error ? error.message : 'The card refund was not accepted');
  }
  if (result.status === 'failed' || result.status === 'cancelled') {
    throw new UnprocessableEntityError(`The card refund was declined${result.failureReason ? ` (${result.failureReason})` : ''}`);
  }
  if (result.amount !== cents) {
    throw new UnprocessableEntityError(`The processor refunded ${result.amount} cents, not the ${cents} that was captured`);
  }
  return { method: 'card', cents, refundId: result.refundId, status: result.status };
}

/**
 * A card attempt that never became a payment on the order. Still on the reader: ask the processor, then
 * cancel it. Already approved but never linked: the customer was charged, so refund it. Either way the
 * attempt leaves the open set, so nothing can complete it later.
 */
async function settleOpenAttempt(adapter: DatabaseAdapter, terminal: TerminalPort, orderId: string, attempt: PaymentAttempt): Promise<Refunded | null> {
  let current = attempt;
  if (current.status === 'pending' && current.chargeId) {
    const charge = await terminal.getChargeStatus(current.chargeId);
    await recordChargeOutcome(adapter, { chargeId: current.chargeId, status: charge.status, failureReason: charge.declineCode ?? charge.errorMessage });
    current = (await adapter.getPaymentAttemptById(attempt.id)) ?? current;
  }
  if (current.status === 'pending') {
    if (current.chargeId) {
      try {
        await terminal.cancelCharge(current.chargeId);
      } catch (error) {
        logger.error(`Could not cancel charge ${current.chargeId} for pickup order ${orderId}:`, error);
        throw new ConflictError('A card charge for this order is still on the reader and could not be cancelled. Cancel it on the reader and try again.');
      }
    }
    await adapter.updatePaymentAttempt(current.id, { status: 'cancelled', failureReason: CANCELLED_NOTE });
    return null;
  }
  if (current.status !== 'authorized') return null;
  const refunded = current.chargeId ? await refundCard(terminal, orderId, current.chargeId, current.amountCents) : null;
  await adapter.updatePaymentAttempt(current.id, { status: 'cancelled', failureReason: refunded ? `${CANCELLED_NOTE}; charge refunded` : CANCELLED_NOTE });
  return refunded;
}

/** What each recorded payment returns to the customer. Anything this store cannot return automatically refuses before money moves. */
async function refundPayments(adapter: DatabaseAdapter, terminal: TerminalPort, order: Order): Promise<Refunded[]> {
  const payments = (order.payments ?? []) as Array<{ method: string; amount: number; reference: string | null; tenderName?: string | null }>;
  const unsupported = payments.find((p) => !RECORDED_TENDERS.includes(p.method));
  if (unsupported) {
    throw new UnprocessableEntityError(`Part of this order was paid with ${unsupported.method.replace('_', ' ')}, which cannot be refunded here. Refund it from the returns desk.`);
  }
  const paidCents = payments.reduce((sum, p) => sum + toCents(Number(p.amount)), 0);
  if (paidCents > toCents(Number(order.total))) {
    throw new UnprocessableEntityError('The payments recorded on this order add up to more than its total');
  }
  const refunded: Refunded[] = [];
  for (const payment of payments) {
    const cents = toCents(Number(payment.amount));
    if (payment.method !== 'card') {
      refunded.push({ method: payment.method === 'custom' ? (payment.tenderName ?? 'custom') : payment.method, cents, status: 'completed' });
      continue;
    }
    const attempt = payment.reference ? await adapter.getPaymentAttemptByChargeId(payment.reference) : null;
    if (!attempt || attempt.orderId !== order.id || attempt.amountCents !== cents) {
      throw new UnprocessableEntityError('The card payment on this order does not match its recorded charge, so it was not refunded');
    }
    refunded.push(await refundCard(terminal, order.id, String(payment.reference), cents));
  }
  return refunded;
}

async function recordRefunds(adapter: DatabaseAdapter, orderId: string, refunds: Refunded[], userId?: string): Promise<void> {
  for (const r of refunds) {
    await adapter.createRefundTransaction({
      returnId: null,
      orderId,
      transactionType: 'full_refund',
      amount: r.cents / 100,
      paymentMethod: r.method,
      status: r.status,
      processorTransactionId: r.refundId ?? null,
      processedBy: userId ?? null,
    });
  }
}

async function loadOrder(adapter: DatabaseAdapter, id: string): Promise<Order> {
  const order = await adapter.getOrderById(id);
  if (!order || !order.fulfillmentStatus) throw new NotFoundError('Pickup order not found');
  return order;
}

/**
 * Cancels a pickup order before hand-over. One request claims the order (a compare-and-set) and only the
 * claim holder moves money, so concurrent cancels cannot refund twice; a repeat after success is a no-op.
 * The claim is released if anything fails, and the processor refund carries a stable key, so a retry
 * after a failure or a lost response still pays out once.
 */
export async function cancelPickupOrder(adapter: DatabaseAdapter, orderId: string, userId?: string): Promise<CancelOutcome> {
  const first = await loadOrder(adapter, orderId);
  if (first.fulfillmentStatus === 'CANCELED') return { order: first, alreadyCancelled: true, refund: 'none', refundedCents: 0 };
  if (!(await adapter.claimPickupCancel(orderId, Date.now()))) {
    const again = await loadOrder(adapter, orderId);
    if (again.fulfillmentStatus === 'CANCELED') return { order: again, alreadyCancelled: true, refund: 'none', refundedCents: 0 };
    if (['SUBMITTED', 'CONFIRMED', 'READY', 'AWAITING_PICKUP'].includes(String(again.fulfillmentStatus))) {
      throw new ConflictError('This order is already being cancelled', CANCEL_IN_PROGRESS);
    }
    throw new ConflictError(`An order that is ${again.fulfillmentStatus} cannot be cancelled`);
  }
  try {
    // Re-read under the claim: payment is refused while it is held, so what is paid now stays paid.
    const order = await loadOrder(adapter, orderId);
    const { terminal } = await resolveTerminal(adapter);
    const refunds: Refunded[] = [];
    for (let open = await adapter.findOpenPickupAttempt(orderId); open; open = await adapter.findOpenPickupAttempt(orderId)) {
      const refunded = await settleOpenAttempt(adapter, terminal, orderId, open);
      if (refunded) refunds.push(refunded);
    }
    if (order.paid) refunds.push(...(await refundPayments(adapter, terminal, order)));
    const paidExternally = order.paid && refunds.length === 0 && order.externalPaidCents != null;
    if (order.paid && refunds.length === 0 && !paidExternally) {
      throw new UnprocessableEntityError('This order is marked paid but has no recorded payment to refund. Resolve it from the returns desk.');
    }
    await recordRefunds(adapter, orderId, refunds, userId);
    const refund: CancelRefund = paidExternally ? 'external' : refunds.length > 0 ? 'store' : 'none';
    await adapter.completePickupCancel(orderId, refund);
    return { order: await loadOrder(adapter, orderId), alreadyCancelled: false, refund, refundedCents: refunds.reduce((s, r) => s + r.cents, 0) };
  } catch (error) {
    await adapter.releasePickupCancel(orderId).catch((e) => logger.error(`Could not release the cancel claim on ${orderId}:`, e));
    throw error;
  }
}

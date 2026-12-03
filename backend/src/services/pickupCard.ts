import { ConflictError, NotFoundError, UnprocessableEntityError } from '../utils/errors';
import type { DatabaseAdapter } from './database';
import type { CallerRegister } from '../api/middleware/registerContext';
import { resolveTerminal } from './terminalGateway';
import { recordChargeOutcome } from './paymentOutcome';
import { toCents } from './pricing';
import { CANCEL_CLAIM_STALE_MS } from '../adapters/db/types';

export const CARD_PENDING = 'CARD_PENDING';
export const CARD_NOT_APPROVED = 'CARD_NOT_APPROVED';
const CURRENCY = 'USD';

/** An unsettled attempt already exists: never charge again. Pending is reported as such, authorized is handed back to pay with. */
function reuseOpenAttempt(attempt: { id: string; status: string; chargeId: string | null; amountCents: number }) {
  if (attempt.status === 'pending') {
    throw new ConflictError('A card charge for this order is already waiting on the reader', CARD_PENDING, { attemptId: attempt.id });
  }
  return { chargeId: attempt.chargeId ?? '', status: 'approved' as const, attemptId: attempt.id, amount: attempt.amountCents };
}

/** The terminal charge for a pickup order's stored total. The attempt carries the order id, which is what binds the two. */
function isCancelling(order: { fulfillmentStatus?: unknown; cancelClaimedAt?: unknown } | null): boolean {
  if (!order || order.fulfillmentStatus === 'CANCELED') return true;
  return typeof order.cancelClaimedAt === 'number' && order.cancelClaimedAt >= Date.now() - CANCEL_CLAIM_STALE_MS;
}

export async function startPickupCharge(
  adapter: DatabaseAdapter,
  order: { id: string; total: unknown },
  register: CallerRegister,
  cashier: { shiftId?: string; userId?: string }
) {
  const { terminal, provider } = await resolveTerminal(adapter, register);
  const amountCents = toCents(Number(order.total));
  const existing = await adapter.findOpenPickupAttempt(order.id);
  if (existing) return reuseOpenAttempt(existing);
  const attempt = await adapter.createPaymentAttempt({
    registerId: register.id,
    cashierUserId: cashier.userId,
    shiftId: cashier.shiftId,
    amountCents,
    currency: CURRENCY,
    provider,
    cartSnapshot: { pickupOrderId: order.id },
  });
  // Claim-then-check instead of a row lock held across the reader round trip: every request inserts its
  // attempt first, and only the oldest open one may charge; a loser marks its own row failed and reuses it.
  const winner = await adapter.findOpenPickupAttempt(order.id);
  if (winner && winner.id !== attempt.id) {
    await adapter.updatePaymentAttempt(attempt.id, { status: 'failed', failureReason: 'Superseded by an earlier charge for this order' });
    return reuseOpenAttempt(winner);
  }
  // A cancel claims the order before it sweeps open attempts, and this attempt was inserted before this
  // read, so one of the two always sees the other: either the sweep cancels this attempt or this backs out.
  const current = await adapter.getOrderById(order.id);
  if (isCancelling(current)) {
    await adapter.updatePaymentAttempt(attempt.id, { status: 'failed', failureReason: 'The order is being cancelled' });
    throw new ConflictError('This order is being cancelled and takes no payment');
  }
  const startedAt = Date.now();
  let result;
  try {
    result = await terminal.createCharge(amountCents, CURRENCY, {
      description: `Pickup order ${order.id}`,
      idempotencyKey: attempt.id,
      metadata: { attempt_id: attempt.id, register_id: register.id },
    });
  } catch (error) {
    await adapter.updatePaymentAttempt(attempt.id, {
      status: 'failed',
      failureReason: error instanceof Error ? error.message : 'Could not start the charge',
    });
    throw error;
  }
  await adapter.updatePaymentAttempt(attempt.id, { chargeId: result.chargeId });
  await adapter.createTerminalTransaction({
    amount: amountCents,
    currency: CURRENCY,
    provider,
    chargeId: result.chargeId,
    status: result.status,
    startedAt,
  });
  return { ...result, attemptId: attempt.id, amount: amountCents };
}

/**
 * Checks a card attempt may pay this order and returns its charge id. Looks at the processor when the
 * outcome has not been recorded yet, through the same recordChargeOutcome the register and webhook use.
 * Pending or not approved throws, so nothing is marked paid.
 */
export async function requireApprovedAttempt(
  adapter: DatabaseAdapter,
  order: { id: string; total: unknown },
  attemptId: string,
  register: CallerRegister
): Promise<{ attemptId: string; chargeId: string }> {
  let attempt = await adapter.getPaymentAttemptById(attemptId);
  const snapshot = attempt?.cartSnapshot as { pickupOrderId?: string } | null | undefined;
  if (!attempt || snapshot?.pickupOrderId !== order.id) throw new NotFoundError('That card payment could not be found for this order');
  if (attempt.orderId) throw new ConflictError('That card payment has already been recorded against a sale');
  if (attempt.amountCents !== toCents(Number(order.total))) {
    throw new UnprocessableEntityError('The card charge does not match the order total');
  }
  if (attempt.status === 'pending' && attempt.chargeId) {
    const { terminal } = await resolveTerminal(adapter, register);
    const charge = await terminal.getChargeStatus(attempt.chargeId);
    await recordChargeOutcome(adapter, {
      chargeId: attempt.chargeId,
      status: charge.status,
      failureReason: charge.declineCode ?? charge.errorMessage,
    });
    attempt = (await adapter.getPaymentAttemptById(attemptId)) ?? attempt;
  }
  if (attempt.status === 'pending') throw new ConflictError('The card payment is still waiting on the reader', CARD_PENDING);
  if (attempt.status !== 'authorized' || !attempt.chargeId) {
    throw new ConflictError(attempt.failureReason ? `The card was not approved: ${attempt.failureReason}` : 'The card was not approved', CARD_NOT_APPROVED);
  }
  return { attemptId: attempt.id, chargeId: attempt.chargeId };
}

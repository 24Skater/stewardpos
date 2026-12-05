import { Router, Response, NextFunction } from 'express';
import { z } from 'zod';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requirePermission } from '../middleware/authorize';
import { resolveCallerRegister } from '../middleware/registerContext';
import { SHIFT_REQUIRED } from '../middleware/registerErrorCodes';
import { ConflictError, NotFoundError, ServiceUnavailableError, UnprocessableEntityError, ValidationError } from '../../utils/errors';
import db from '../../services/database';
import logger from '../../utils/logger';
import { audit } from '../../services/audit';
import { isFeatureOn } from '../../services/features';
import { getOpenShift, touchShift } from '../../services/registerShifts';
import { calculateChange } from '../../services/pricing';
import { cashPortion, resolveCustomTenders, validateTender } from '../../services/tender';
import { bindGiftCardPayments, actorOf as giftCardActorOf } from '../../services/giftCards';
import { lockoutKeys } from '../../services/giftCardLockout';
import { renderTemplate } from '../../services/templates';
import { sendEmail } from '../../services/email';
import { sendSms } from '../../services/sms';
import { startPickupCharge, requireApprovedAttempt } from '../../services/pickupCard';
import { cancelPickupOrder } from '../../services/pickupCancel';
import { TerminalUnavailableError } from '../../terminal/errors';
import type { PickupSearch } from '../../adapters/db/types';

const router = Router();
router.use(authenticate);

export const PAYMENT_REQUIRED = 'PAYMENT_REQUIRED';

/** Where an order may go next. CANCELED and REFUNDED are not reachable here: they need stock and money handled. */
export const PICKUP_TRANSITIONS: Readonly<Record<string, readonly string[]>> = {
  SUBMITTED: ['CONFIRMED', 'READY'],
  CONFIRMED: ['READY'],
  READY: ['AWAITING_PICKUP', 'PICKED_UP'],
  AWAITING_PICKUP: ['PICKED_UP'],
  PICKED_UP: ['COMPLETED'],
};
const OPEN_STATUSES = ['SUBMITTED', 'CONFIRMED', 'READY', 'AWAITING_PICKUP', 'PICKED_UP'];
// PICKED_UP stays listed so a hand-over that stopped before COMPLETED can be finished.
const DEFAULT_STATUSES = ['READY', 'AWAITING_PICKUP', 'PICKED_UP'];
const MAX_RESULTS = 50;
const MIN_PHONE_DIGITS = 4;

const querySchema = z.object({
  q: z.string().trim().max(60).optional(),
  status: z.string().optional(),
});

const statusSchema = z.object({ status: z.enum(['CONFIRMED', 'READY', 'AWAITING_PICKUP', 'PICKED_UP', 'COMPLETED']) }).strict();

const paySchema = z
  .object({
    payments: z
      .array(
        z.object({
          method: z.enum(['cash', 'card', 'store_credit', 'gift_card', 'zelle', 'other', 'custom']),
          amount: z.number(),
          // Blank is allowed: whether a reference is needed is the payment type's rule, checked in resolveCustomTenders.
          reference: z.string().trim().max(128).optional(),
          tenderTypeId: z.string().uuid().optional(),
        })
      )
      .min(1)
      .max(10),
    /** Cash handed over; the server works out the change. */
    cashTendered: z.number().min(0).optional(),
    /** From POST /orders/:id/card-charge; required for, and only valid with, a lone card payment. */
    attemptId: z.string().uuid().optional(),
  })
  .strict();

const escapeLike = (v: string): string => v.replace(/[\\%_]/g, (c) => `\\${c}`);

/** A code lookup is exact; name and phone are partial. Every kind may match several orders. */
function buildSearch(q: string | undefined): PickupSearch | null {
  if (!q) return null;
  const digits = q.replace(/\D/g, '');
  return {
    code: q.toUpperCase(),
    namePattern: `%${escapeLike(q.toLowerCase())}%`,
    phonePattern: digits.length >= MIN_PHONE_DIGITS ? `%${escapeLike(digits)}%` : null,
  };
}

async function requirePickupOn(): Promise<void> {
  if (!isFeatureOn(await db.getAdapter().getSettings(), 'pickup')) throw new NotFoundError('Not found');
}

async function loadPickupOrder(id: string) {
  const order = await db.getAdapter().getOrderById(id);
  if (!order || !order.fulfillmentStatus) throw new NotFoundError('Pickup order not found');
  return order;
}

/** Best effort: the order is already ready, so a failed message is logged, never raised. */
async function notifyReady(order: Record<string, unknown>): Promise<void> {
  try {
    const orderId = String(order.pickupCode ?? order.externalId ?? order.id);
    const vars = { customerName: String(order.customerName ?? 'there'), orderId };
    if (order.customerEmail) {
      const rendered = await renderTemplate('pickup_ready', 'email', vars);
      if (rendered.enabled) {
        await sendEmail({ to: String(order.customerEmail), subject: rendered.subject, template: 'pickup_ready', text: rendered.text, html: rendered.html });
      }
    }
    if (order.customerPhone && isFeatureOn(await db.getAdapter().getSettings(), 'sms')) {
      const rendered = await renderTemplate('pickup_ready', 'sms', vars);
      if (rendered.enabled) await sendSms(String(order.customerPhone), rendered.text, 'pickup_ready');
    }
  } catch (error) {
    logger.error(`Could not tell the customer order ${String(order.id)} is ready`, error);
  }
}

/**
 * GET /api/pickup/orders?q=&status=
 * Open pickup orders. With `q`, matches the pickup code exactly or the name or phone digits partly. Pickup
 * codes are not unique, so this always returns a list; the caller must pick, never assume the first.
 */
router.get('/orders', requirePermission('orders', 'read'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    await requirePickupOn();
    const { q, status } = querySchema.parse(req.query);
    const search = buildSearch(q);
    // A search covers every open order; the default list is what is waiting at the counter.
    const requested = status ? status.split(',').filter((s) => s in PICKUP_TRANSITIONS || s === 'COMPLETED') : [];
    const statuses = requested.length > 0 ? requested : search ? OPEN_STATUSES : DEFAULT_STATUSES;
    const adapter = db.getAdapter();
    const ids = await adapter.findPickupOrderIds(statuses, search, MAX_RESULTS);
    // shortcut: one read per order (at most 50), fine for a counter queue; batch if lists grow.
    const orders = await Promise.all(ids.map((id) => adapter.getOrderById(id)));
    res.json({ success: true, data: orders.filter(Boolean) });
  } catch (error) {
    if (error instanceof z.ZodError) return next(new ValidationError(error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(', ')));
    next(error);
  }
});

/**
 * POST /api/pickup/orders/:id/status  { status }
 * One allowed step. Handing over (PICKED_UP) needs the order paid; payment goes through /pay.
 */
router.post('/orders/:id/status', requirePermission('orders', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    await requirePickupOn();
    const parsed = statusSchema.safeParse(req.body);
    if (!parsed.success) throw new ValidationError(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(', '));
    const to = parsed.data.status;
    const before = await loadPickupOrder(req.params.id);
    const from = String(before.fulfillmentStatus);
    if (!PICKUP_TRANSITIONS[from]?.includes(to)) {
      throw new ConflictError(`An order that is ${from} cannot move to ${to}`);
    }
    if (to === 'PICKED_UP' && !before.paid) {
      throw new ConflictError('This order is not paid. Take payment before handing it over.', PAYMENT_REQUIRED);
    }
    await db.getAdapter().transitionFulfillment(req.params.id, from, to);
    await audit(req, { action: 'update', entity: 'order', entityId: req.params.id, before: { fulfillmentStatus: from }, after: { fulfillmentStatus: to } });
    const order = await loadPickupOrder(req.params.id);
    if (to === 'READY') await notifyReady(order);
    res.json({ success: true, data: order });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/pickup/orders/:id/cancel
 * Cancels an order before hand-over: stock goes back, a paid order is refunded to its original tender
 * (card through the terminal), an externally paid one is left for the sender to refund. Repeating it is
 * safe: a cancelled order answers 200 and nothing is refunded again. Same permission as returns.
 */
router.post('/orders/:id/cancel', requirePermission('returns', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    await requirePickupOn();
    const before = await loadPickupOrder(req.params.id);
    const outcome = await cancelPickupOrder(db.getAdapter(), req.params.id, req.user?.id);
    if (!outcome.alreadyCancelled) {
      await audit(req, {
        action: outcome.refundedCents > 0 ? 'refund' : 'update',
        entity: 'order',
        entityId: req.params.id,
        before: { fulfillmentStatus: before.fulfillmentStatus },
        after: { fulfillmentStatus: 'CANCELED', refund: outcome.refund, refundedCents: outcome.refundedCents },
      });
    }
    res.json({ success: true, data: { ...outcome.order, alreadyCancelled: outcome.alreadyCancelled, refund: outcome.refund, refundedCents: outcome.refundedCents } });
  } catch (error) {
    if (error instanceof TerminalUnavailableError) return next(new ServiceUnavailableError(error.message));
    next(error);
  }
});

/** Whether Card can be offered: the register has its own terminal or the store has card payments on. */
router.get('/card-terminal', requirePermission('orders', 'read'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    await requirePickupOn();
    const register = await resolveCallerRegister(req);
    const settings = await db.getAdapter().getSettings();
    const card = ((settings?.config as Record<string, any> | undefined)?.paymentMethods ?? {}).card;
    res.json({ success: true, data: { available: Boolean(register.terminalProvider || card?.enabled) } });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/pickup/orders/:id/card-charge
 * Starts a terminal charge for the order's stored total on this register's reader. The order stays unpaid:
 * /pay with the returned attemptId marks it paid once the charge is approved.
 */
router.post('/orders/:id/card-charge', requirePermission('orders', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    await requirePickupOn();
    const adapter = db.getAdapter();
    const order = await loadPickupOrder(req.params.id);
    if (order.paid) throw new ConflictError('This order is already paid');
    if (['CANCELED', 'REFUNDED'].includes(String(order.fulfillmentStatus))) {
      throw new ConflictError(`An order that is ${order.fulfillmentStatus} takes no payment`);
    }
    const register = await resolveCallerRegister(req);
    if (register.status !== 'active') throw new ConflictError(`Register ${register.displayCode} is not active`);
    const openShift = await getOpenShift(adapter, register.id);
    if (!openShift && register.requireSignIn) {
      throw new ConflictError(`Register ${register.displayCode} requires a cashier to sign in with a PIN before taking payment`, SHIFT_REQUIRED);
    }
    const charge = await startPickupCharge(adapter, order as { id: string; total: unknown }, register, {
      shiftId: openShift ? String(openShift.id) : undefined,
      userId: req.user?.id,
    });
    res.status(202).json({ success: true, data: charge });
  } catch (error) {
    if (error instanceof TerminalUnavailableError) return next(new ServiceUnavailableError(error.message));
    next(error);
  }
});

/**
 * POST /api/pickup/orders/:id/pay  { payments, cashTendered? }
 * Normal tender at the register for an order that arrived unpaid. The amount owed is the server's stored
 * total, never anything the client sends; the tender must add up to it exactly, as at checkout.
 * Card is a lone payment backed by an approved attemptId from /card-charge; the order is paid only once that
 * charge is approved, and the attempt then belongs to this order.
 */
router.post('/orders/:id/pay', requirePermission('orders', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    await requirePickupOn();
    const parsed = paySchema.safeParse(req.body);
    if (!parsed.success) throw new ValidationError(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(', '));
    const adapter = db.getAdapter();
    const order = await loadPickupOrder(req.params.id);
    if (order.paid) throw new ConflictError('This order is already paid');
    if (['CANCELED', 'REFUNDED'].includes(String(order.fulfillmentStatus))) {
      throw new ConflictError(`An order that is ${order.fulfillmentStatus} takes no payment`);
    }

    const register = await resolveCallerRegister(req);
    if (register.status !== 'active') throw new ConflictError(`Register ${register.displayCode} is not active`);
    const openShift = await getOpenShift(adapter, register.id);
    if (!openShift && register.requireSignIn) {
      throw new ConflictError(`Register ${register.displayCode} requires a cashier to sign in with a PIN before taking payment`, SHIFT_REQUIRED);
    }

    const tender = validateTender(await resolveCustomTenders(adapter, parsed.data.payments, false), Number(order.total));
    const hasCard = tender.payments.some((p) => p.method === 'card');
    if (hasCard !== (parsed.data.attemptId !== undefined) || (hasCard && tender.payments.length > 1)) {
      throw new ValidationError('A card payment must be the only payment and carry its attemptId');
    }
    const card = hasCard ? await requireApprovedAttempt(adapter, order as { id: string; total: unknown }, parsed.data.attemptId as string, register) : null;
    if (card) tender.payments[0] = { ...tender.payments[0], reference: card.chargeId };
    if (!register.acceptsCash && cashPortion(tender.payments) > 0) {
      throw new UnprocessableEntityError(`Register ${register.displayCode} does not accept cash`);
    }
    const payments = await bindGiftCardPayments(tender.payments, lockoutKeys(register.id, req.ip));
    const cashDollars = cashPortion(tender.payments);
    const cash =
      parsed.data.cashTendered === undefined
        ? {}
        : { amountTendered: parsed.data.cashTendered, changeGiven: calculateChange(cashDollars, parsed.data.cashTendered) };
    const drawer = cashDollars > 0 ? await adapter.getOpenDrawerSession(register.id) : null;

    await adapter.payPickupOrder(req.params.id, {
      ...cash,
      payments,
      paymentMethod: tender.summaryMethod,
      registerId: register.id,
      cashierUserId: openShift ? String(openShift.userId) : req.user?.id,
      drawerSessionId: drawer?.id ?? null,
      giftCardActorId: giftCardActorOf(req),
    });
    if (card) {
      // The order is paid and atomic; failing to link the attempt only leaves it listed for reconciliation.
      try {
        await adapter.updatePaymentAttempt(card.attemptId, { status: 'completed', orderId: req.params.id });
        await adapter.updateTerminalTransactionByChargeId(card.chargeId, { orderId: req.params.id, status: 'approved' });
      } catch (error) {
        logger.error(`Order ${req.params.id} paid but attempt ${card.attemptId} not linked`, error);
      }
    }
    if (openShift) await touchShift(adapter, String(openShift.id));
    await audit(req, {
      action: 'update',
      entity: 'order',
      entityId: req.params.id,
      before: { paid: false },
      after: { paid: true, paymentMethod: tender.summaryMethod, registerId: register.id },
    });
    res.json({ success: true, data: await loadPickupOrder(req.params.id) });
  } catch (error) {
    next(error);
  }
});

export default router;

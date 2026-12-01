import { Router, Response, NextFunction } from 'express';
import { z } from 'zod';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requirePermission } from '../middleware/authorize';
import { resolveCallerRegister } from '../middleware/registerContext';
import { SHIFT_REQUIRED } from '../middleware/registerErrorCodes';
import { ConflictError, NotFoundError, UnprocessableEntityError, ValidationError } from '../../utils/errors';
import db from '../../services/database';
import logger from '../../utils/logger';
import { audit } from '../../services/audit';
import { isFeatureOn } from '../../services/features';
import { getOpenShift, touchShift } from '../../services/registerShifts';
import { calculateChange } from '../../services/pricing';
import { cashPortion, validateTender } from '../../services/tender';
import { bindGiftCardPayments, actorOf as giftCardActorOf } from '../../services/giftCards';
import { lockoutKeys } from '../../services/giftCardLockout';
import { renderTemplate } from '../../services/templates';
import { sendEmail } from '../../services/email';
import { sendSms } from '../../services/sms';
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
          method: z.enum(['cash', 'store_credit', 'gift_card', 'zelle', 'other']),
          amount: z.number(),
          reference: z.string().trim().min(1).max(128).optional(),
        })
      )
      .min(1)
      .max(10),
    /** Cash handed over; the server works out the change. */
    cashTendered: z.number().min(0).optional(),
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
 * POST /api/pickup/orders/:id/pay  { payments, cashTendered? }
 * Normal tender at the register for an order that arrived unpaid. The amount owed is the server's stored
 * total, never anything the client sends; the tender must add up to it exactly, as at checkout.
 * Card is not offered: the processor flow prices a cart, and nothing here would tie a charge to this order.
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

    const tender = validateTender(parsed.data.payments, Number(order.total));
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

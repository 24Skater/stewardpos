import { Router, Response, NextFunction } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import config from '../../config';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requirePermission } from '../middleware/authorize';
import { resolveCallerRegister } from '../middleware/registerContext';
import { ValidationError } from '../../utils/errors';
import * as giftCards from '../../services/giftCards';
import { lockoutKeys } from '../../services/giftCardLockout';

const router = Router();
router.use(authenticate);

/**
 * Gift cards.
 *
 * Lookup is the cashier's (it sits beside taking payment, so `orders.write`). Giving value away
 * outside a sale (issue, reload) and writing a card off (void) is `discounts.write`: the manager
 * permission that already governs ad-hoc discounts. Admins pass every permission check; a cashier
 * role does not hold it. Every write is audited by the service. A card is normally sold, and a sale
 * goes through checkout (`giftCards` on `POST /api/orders`), so these three are the exception.
 *
 * No response here ever carries a stored code or hash; the plaintext code appears once, in the
 * response to the request that created the card.
 */

/** Hits and misses alike; the lockout (services/giftCardLockout.ts) is what counts the misses. */
const lookupLimiter = rateLimit({
  windowMs: config.rateLimit.windowMs,
  max: config.rateLimit.maxGiftCardLookups,
  message: 'Too many gift card lookups. Please try again later.',
  standardHeaders: true,
  legacyHeaders: false,
});

const lookupSchema = z.object({ code: z.string().min(1).max(64) });
const amountSchema = z.object({ amountCents: z.number().int() });
const idSchema = z.string().uuid();

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0].message);
  return parsed.data;
}

router.post('/lookup', lookupLimiter, requirePermission('orders', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { code } = parse(lookupSchema, req.body);
    const register = await resolveCallerRegister(req);
    const card = await giftCards.resolveForUse(code, lockoutKeys(register.id, req.ip));
    const lapsed = card.status === 'active' && card.expiresAt !== null && card.expiresAt <= Date.now();
    res.json({
      success: true,
      data: {
        id: card.id,
        last4: card.last4,
        status: lapsed ? 'expired' : card.status,
        balanceCents: card.balanceCents,
        expiresAt: card.expiresAt,
      },
    });
  } catch (error) {
    next(error);
  }
});

router.post('/', requirePermission('discounts', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { amountCents } = parse(amountSchema, req.body);
    const issued = await giftCards.issue(req, amountCents);
    res.status(201).json({ success: true, data: issued });
  } catch (error) {
    next(error);
  }
});

router.post('/:id/reload', requirePermission('discounts', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const id = parse(idSchema, req.params.id);
    const { amountCents } = parse(amountSchema, req.body);
    const card = await giftCards.reload(req, id, amountCents);
    res.json({ success: true, data: card });
  } catch (error) {
    next(error);
  }
});

router.post('/:id/void', requirePermission('discounts', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const card = await giftCards.voidCard(req, parse(idSchema, req.params.id));
    res.json({ success: true, data: card });
  } catch (error) {
    next(error);
  }
});

export default router;

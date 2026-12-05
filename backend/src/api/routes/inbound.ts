import crypto from 'crypto';
import { Router, Response, NextFunction } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import config from '../../config';
import { authenticate, AuthRequest } from '../middleware/auth';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../utils/errors';
import { normalizePhone } from '../../utils/phone';
import db from '../../services/database';
import logger from '../../utils/logger';
import { audit } from '../../services/audit';
import { isFeatureOn } from '../../services/features';
import { toCents, toDollars } from '../../services/pricing';
import { donationRequestSchema } from '../../services/donations';
import { resolveSaleCampaign } from '../../services/campaigns';
import { modifierOptionIds, priceCart, type CartLine } from '../../services/cartPricing';
import { DUPLICATE_EXTERNAL_ORDER } from '../../adapters/db/types';

const router = Router();
router.use(authenticate);

export const INBOUND_SCOPE = 'orders:inbound';
const MAX_LINES = 50;
const MAX_QUANTITY = 999;
const MAX_PAID_CENTS = 100_000_000;
// No 0/O/1/I/L: a code read aloud or typed at a counter must not be ambiguous.
const PICKUP_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const PICKUP_CODE_LENGTH = 6;

/**
 * POST /api/inbound/orders
 *
 * An order placed outside the store (web shop, delivery app) for pickup. Callable only with an API
 * key carrying the `orders:inbound` scope; a user session, or a key without the scope, is refused.
 */

const lineSchema = z
  .object({
    sku: z.string().trim().min(1).max(64).optional(),
    productId: z.string().trim().min(1).max(64).optional(),
    variantId: z.string().trim().min(1).max(64).optional(),
    quantity: z.number().int().min(1).max(MAX_QUANTITY),
    modifierOptionIds: modifierOptionIds.optional(),
  })
  .strict()
  .refine((line) => (line.sku === undefined) !== (line.productId === undefined), {
    message: 'Give each line either a sku or a productId',
  })
  .refine((line) => line.sku === undefined || line.variantId === undefined, {
    message: 'A sku already names its variant',
  });

const inboundOrderSchema = z
  .object({
    externalSource: z.string().trim().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/i, 'externalSource must be 1-40 letters, digits, - or _'),
    externalId: z.string().trim().min(1).max(128),
    customer: z
      .object({
        name: z.string().trim().min(1).max(120).optional(),
        email: z.string().trim().email().max(254).optional(),
        phone: z.string().trim().min(1).max(40).optional(),
      })
      .strict()
      .default({}),
    lines: z.array(lineSchema).max(MAX_LINES),
    /** A donation on the order: the amount only; refused when the store has donations off or over its cap. */
    donation: donationRequestSchema.optional(),
    /** A campaign by id, open for new sales; an unknown or another org's id is a 400. */
    campaignId: z.string().max(64).optional(),
    /** What the sender already charged; null means the customer pays at pickup. Never used as the price. */
    paid: z
      .object({
        amountCents: z.number().int().min(0).max(MAX_PAID_CENTS),
        reference: z.string().trim().min(1).max(128),
      })
      .strict()
      .nullable(),
  })
  .strict()
  .refine((order) => order.lines.length > 0 || order.donation !== undefined, {
    message: 'An order needs at least one line',
    path: ['lines'],
  });

type InboundOrder = z.infer<typeof inboundOrderSchema>;

// Keyed by API key, not IP: delivery platforms share egress addresses, and the key is the identity.
const inboundLimiter = rateLimit({
  windowMs: config.rateLimit.windowMs,
  max: config.rateLimit.maxInboundOrders,
  keyGenerator: (req) => (req as AuthRequest).apiKey?.id ?? 'unauthenticated',
  message: 'Too many inbound orders. Please try again later.',
  standardHeaders: true,
  legacyHeaders: false,
});

function requireInboundScope(req: AuthRequest, _res: Response, next: NextFunction): void {
  if (!req.apiKey?.scopes.includes(INBOUND_SCOPE)) {
    return next(new ForbiddenError('This API key cannot post inbound orders'));
  }
  next();
}

function pickupCode(): string {
  return Array.from({ length: PICKUP_CODE_LENGTH }, () => PICKUP_ALPHABET[crypto.randomInt(PICKUP_ALPHABET.length)]).join('');
}

/** Turn sku lines into catalog ids; an unknown or ambiguous sku refuses the whole order. */
async function resolveLines(lines: InboundOrder['lines']): Promise<CartLine[]> {
  const adapter = db.getAdapter();
  const resolved: CartLine[] = [];
  for (const line of lines) {
    if (line.sku === undefined) {
      resolved.push({ productId: line.productId!, variantId: line.variantId, quantity: line.quantity, modifierOptionIds: line.modifierOptionIds });
      continue;
    }
    const matches = await adapter.findVariantsBySku(line.sku);
    if (matches.length === 0) throw new ValidationError(`Unknown sku "${line.sku}"`);
    if (matches.length > 1) throw new ValidationError(`The sku "${line.sku}" matches more than one product`);
    resolved.push({ ...matches[0], quantity: line.quantity, modifierOptionIds: line.modifierOptionIds });
  }
  return resolved;
}

router.post('/orders', inboundLimiter, requireInboundScope, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const adapter = db.getAdapter();
    if (!isFeatureOn(await adapter.getSettings(), 'pickup')) throw new NotFoundError('Not found');

    const parsed = inboundOrderSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new ValidationError(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(', '));
    }
    const body = parsed.data;
    const orgId = req.orgId!;
    const source = body.externalSource.toLowerCase();

    // A retry returns the original; the unique index below is what holds when two arrive at once.
    const replay = async (): Promise<Response> => {
      const existing = await adapter.getOrderByExternalId(orgId, source, body.externalId);
      return res.status(200).json({ success: true, data: existing, replayed: true });
    };
    if (await adapter.getOrderByExternalId(orgId, source, body.externalId)) return void (await replay());

    const campaignId = await resolveSaleCampaign({ requested: body.campaignId, registerDefaultId: null });

    // The server prices every line from the catalog; nothing the sender says about money is used.
    const priced = await priceCart(await resolveLines(body.lines), [], { mayGrantManualDiscount: false }, { donation: body.donation });
    const totalCents = toCents(priced.total);
    const priceMismatch = body.paid !== null && body.paid.amountCents !== totalCents;
    if (priceMismatch) {
      logger.warn(`Inbound order ${source}/${body.externalId}: sender charged ${body.paid!.amountCents}, server total ${totalCents}`);
    }

    let order;
    try {
      order = await adapter.createOrder({
        ...priced,
        campaignId,
        orgId,
        externalSource: source,
        externalId: body.externalId,
        customerName: body.customer.name ?? null,
        customerEmail: body.customer.email ?? null,
        customerPhone: (body.customer.phone && normalizePhone(body.customer.phone)) || null,
        fulfillmentStatus: 'SUBMITTED',
        pickupCode: pickupCode(),
        paid: body.paid !== null,
        externalPaidCents: body.paid?.amountCents ?? null,
        priceMismatch,
        paymentMethod: body.paid ? `External (${source})` : 'Pay at pickup',
        // Recorded at the amount the sender actually took, so a mismatch is visible in the payment itself.
        payments: body.paid
          ? [{ method: 'other', amount: toDollars(body.paid.amountCents), reference: body.paid.reference }]
          : [],
      });
    } catch (error) {
      if (error instanceof ConflictError && error.code === DUPLICATE_EXTERNAL_ORDER) return void (await replay());
      throw error;
    }

    await audit(req, {
      action: 'create',
      entity: 'order',
      entityId: String(order.id),
      after: { externalSource: source, externalId: body.externalId, totalCents, paid: body.paid !== null, priceMismatch },
    });
    res.status(201).json({ success: true, data: order });
  } catch (error) {
    next(error);
  }
});

export default router;

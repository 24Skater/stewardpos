import { Router, Response, NextFunction } from 'express';
import { z } from 'zod';
import rateLimit from 'express-rate-limit';
import config from '../../config';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requirePermission } from '../middleware/authorize';
import { requireDisplayToken, type DisplayRequest } from '../middleware/displayAuth';
import { resolveCallerRegister } from '../middleware/registerContext';
import { ConflictError, ForbiddenError, UnprocessableEntityError, AuthenticationError, ValidationError } from '../../utils/errors';
import { asValidationError } from '../../utils/zod';
import db from '../../services/database';
import logger from '../../utils/logger';
import { audit } from '../../services/audit';
import { isFeatureOn } from '../../services/features';
import { toCents } from '../../services/pricing';
import { priceCart, pricingActor, taxExemptionSchema, giftCardSalesSchema, type PricedCart } from '../../services/cartPricing';
import { DEFAULT_TIP_PRESETS_BPS, TIP_MAX_CENTS, resolveTipCents, tipRequestSchema, type TipRequest } from '../../services/tips';
import { loyaltyRequestSchema } from '../../loyalty';
import { redeemDisplayCode } from '../../services/customerDisplays';
import {
  applyDisplayTip,
  currentChoice,
  EMPTY_VIEW,
  getState,
  setCart,
  snapshotFor,
  subscribe,
  withRegisterLock,
  type DisplayCartView,
  type DisplayRepricer,
  type DisplayTipPrompt,
} from '../../services/displayHub';
import { appliedDiscountSchema, quoteItemSchema } from './orders';

/**
 * Customer-facing display API.
 *
 * Three kinds of caller meet here and none of them can do another's job:
 * - the display itself (`X-Display-Token`): `GET /stream` and, on a touch display with tips on,
 *   `POST /tip`. Nothing else in the API accepts that token.
 * - the register (its normal session plus `X-Register-Token`): `PUT /cart` and `GET /choice`.
 * - nobody yet: `POST /pair`, rate limited in `app.ts`.
 *
 * Every figure a display shows is priced here by `priceCart`; the register sends what is in the cart,
 * never what it costs.
 */
const router = Router();

const KEEPALIVE_MS = 25_000;
const TIP_ATTEMPTS_PER_WINDOW = 30;

const pairSchema = z.object({ code: z.string().trim().min(1, 'A pairing code is required') });

router.post('/pair', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { code } = pairSchema.parse(req.body);
    const result = await redeemDisplayCode(db.getAdapter(), code);
    if (result === 'unknown') throw new AuthenticationError('That pairing code is not valid');
    if (result === 'expired') throw new AuthenticationError('That pairing code has expired');
    if (result === 'already_redeemed') throw new AuthenticationError('That pairing code has already been used');
    if (result === 'retired') throw new UnprocessableEntityError('That register has been retired');

    logger.info(`Customer display ${result.display.id} paired to register ${result.display.registerId}`);
    await audit(req, {
      action: 'create',
      entity: 'customer_display',
      entityId: String(result.display.id),
      after: { registerId: result.display.registerId, isTouch: result.display.isTouch, enrolled: true },
    });
    res.status(201).json({
      success: true,
      data: { token: result.token, isTouch: result.display.isTouch },
      message: 'Save this token now. It will not be shown again.',
    });
  } catch (error) {
    next(asValidationError(error));
  }
});

async function assertDisplayEnabled(): Promise<void> {
  const settings = await db.getAdapter().getSettings();
  if (!isFeatureOn(settings, 'customerDisplay')) throw new ForbiddenError('The customer display is not enabled');
}

/** Name and logo only, so an idle screen can carry the shop's branding. */
async function brandingOf(): Promise<{ storeName: string | null; logoUrl: string | null }> {
  const settings = (await db.getAdapter().getSettings()) as { storeName?: string; logoUrl?: string } | null;
  return { storeName: settings?.storeName ?? null, logoUrl: settings?.logoUrl ?? null };
}

/**
 * GET /api/display/stream
 *
 * Server-sent events: one `snapshot` event on connect and another each time the register's cart
 * changes. Read with fetch, not EventSource, so the token travels in a header and never a URL.
 */
router.get('/stream', requireDisplayToken, async (req: DisplayRequest, res: Response, next: NextFunction) => {
  try {
    await assertDisplayEnabled();
    const display = req.display!;
    const branding = await brandingOf();

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    let closed = false;
    const finish = (): void => {
      if (closed) return;
      closed = true;
      clearInterval(keepalive);
      unsubscribe();
      res.end();
    };
    const unsubscribe = subscribe(display.registerId, {
      displayId: display.id,
      isTouch: display.isTouch,
      push: (snapshot) => {
        if (!closed) res.write(`event: snapshot\ndata: ${JSON.stringify({ ...snapshot, branding })}\n\n`);
      },
      close: finish,
    });
    // Also catches a revocation made on another instance: the revoked row is checked on every tick.
    const keepalive = setInterval(() => {
      void db
        .getAdapter()
        .getCustomerDisplayById(display.id)
        .then((row) => {
          if (!row || row.revokedAt != null) finish();
          else res.write(': keepalive\n\n');
        })
        .catch((error: unknown) => logger.warn('Display keepalive check failed', error));
    }, KEEPALIVE_MS);
    req.on('close', finish);
  } catch (error) {
    next(error);
  }
});

const tipLimiter = rateLimit({
  windowMs: config.rateLimit.windowMs,
  max: TIP_ATTEMPTS_PER_WINDOW,
  keyGenerator: (req) => `display:${(req as DisplayRequest).display?.id ?? 'unknown'}`,
  message: 'Too many tip attempts. Please try again later.',
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * POST /api/display/tip  { presetBps } | { amountCents }
 *
 * A choice, not a charge. The server prices the sale in progress with that tip: a preset has to be one
 * the shop offers, a custom amount has to be allowed and no more than the sale, and the cents come from
 * the server. The register applies the choice to its own sale and still checks out through `priceCart`.
 */
router.post('/tip', requireDisplayToken, tipLimiter, async (req: DisplayRequest, res: Response, next: NextFunction) => {
  try {
    const display = req.display!;
    const settings = await db.getAdapter().getSettings();
    if (!isFeatureOn(settings, 'customerDisplay') || !isFeatureOn(settings, 'tips')) {
      throw new ForbiddenError('Tips are not enabled');
    }
    if (!display.isTouch) throw new ForbiddenError('This display was not paired as a touch screen');

    const tip = tipRequestSchema.parse(req.body);
    const waiting = () => {
      const state = getState(display.registerId);
      return state?.reprice && state.hasSale && state.paymentStatus === 'cart' ? state.reprice : null;
    };
    const tipCents = await withRegisterLock(display.registerId, async () => {
      const reprice = waiting();
      if (!reprice) throw new ConflictError('There is no sale waiting for a tip');
      const { view, baseCents } = await reprice(tip);
      if ('amountCents' in tip && tip.amountCents > baseCents) throw new ValidationError('That tip is more than the sale');
      // Re-checked right before writing: the register may have moved on to tender while we priced.
      if (!waiting()) throw new ConflictError('There is no sale waiting for a tip');
      applyDisplayTip(display.registerId, tip, view);
      return view.tipCents;
    });
    res.json({ success: true, data: { tipCents } });
  } catch (error) {
    next(asValidationError(error));
  }
});

const cartSchema = z.object({
  items: z.array(quoteItemSchema).max(200).default([]),
  giftCards: giftCardSalesSchema.default([]),
  appliedDiscounts: z.array(appliedDiscountSchema).max(50).default([]),
  tip: tipRequestSchema.optional(),
  taxExemption: taxExemptionSchema.optional(),
  loyalty: loyaltyRequestSchema.optional(),
  paymentStatus: z.enum(['cart', 'paying', 'paid']).default('cart'),
});
type CartBody = z.infer<typeof cartSchema>;

function viewOf(priced: PricedCart, giftCardCents: number[]): DisplayCartView {
  const lines = priced.items.map((item) => ({
    name: item.nameSnapshot,
    options: [item.size, item.color, ...item.modifiers.map((m) => m.name)].filter((v): v is string => !!v),
    quantity: item.quantity,
    unitPriceCents: toCents(item.unitPrice),
    totalCents: toCents(item.lineTotal),
  }));
  for (const cents of giftCardCents) {
    lines.push({ name: 'Gift card', options: [], quantity: 1, unitPriceCents: cents, totalCents: cents });
  }
  return {
    lines,
    subtotalCents: toCents(priced.subtotal),
    discountCents: toCents(priced.discountTotal),
    taxCents: toCents(priced.taxTotal),
    tipCents: toCents(priced.tip),
    totalCents: toCents(priced.total),
  };
}

/** The tip buttons, with what each would cost on this sale; null unless tips are on. */
async function promptFor(baseCents: number, hasTip: boolean): Promise<DisplayTipPrompt | null> {
  const settings = (await db.getAdapter().getSettings()) as Parameters<typeof resolveTipCents>[2] & { config?: { tipPresetsBps?: number[]; tipAllowCustom?: boolean } };
  if (hasTip || baseCents <= 0 || !isFeatureOn(settings, 'tips')) return null;
  const presets = settings?.config?.tipPresetsBps ?? DEFAULT_TIP_PRESETS_BPS;
  return {
    options: presets.map((presetBps) => ({ presetBps, tipCents: resolveTipCents({ presetBps }, baseCents, settings) })),
    allowCustom: settings?.config?.tipAllowCustom !== false,
    maxCustomCents: Math.min(baseCents, TIP_MAX_CENTS),
  };
}

/** What a read-only display would show now, for the register to relay to a screen in its own browser. */
async function mirrorOf(registerId: string) {
  return { ...snapshotFor(registerId, false), branding: await brandingOf() };
}

/**
 * PUT /api/display/cart
 *
 * The register reports what is in its cart; the display's figures are priced here, from the catalog.
 * An empty cart sends the display back to idle, and `paymentStatus: 'paid'` with an empty cart shows
 * the thank-you. The reply is the read-only snapshot, so a screen opened from the register's own
 * browser can mirror it without a token.
 */
router.put('/cart', authenticate, requirePermission('orders', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    await assertDisplayEnabled();
    const body = cartSchema.parse(req.body);
    const register = await resolveCallerRegister(req);
    const hasSale = body.items.length + body.giftCards.length > 0;
    await withRegisterLock(register.id, async () => {
      if (!hasSale) {
        setCart(register.id, { view: EMPTY_VIEW, prompt: null, paymentStatus: body.paymentStatus === 'paid' ? 'paid' : 'idle', reprice: null, tip: null });
        return;
      }
      const reprice = repricerFor(req, body, register.allowOpenPrice);
      const { view, baseCents } = await reprice(body.tip ?? null);
      const prompt = body.paymentStatus === 'cart' ? await promptFor(baseCents, body.tip !== undefined) : null;
      setCart(register.id, { view, prompt, paymentStatus: body.paymentStatus, reprice, tip: body.tip ?? null });
    });
    res.json({ success: true, data: await mirrorOf(register.id) });
  } catch (error) {
    next(asValidationError(error));
  }
});

function repricerFor(req: AuthRequest, body: CartBody, registerAllowsOpenPrice: boolean): DisplayRepricer {
  const actor = pricingActor(req.user);
  const giftCardCents = body.giftCards.map((sale) => sale.amountCents);
  return async (tip: TipRequest | null) => {
    const priced = await priceCart(body.items, body.appliedDiscounts, actor, {
      tip: tip ?? undefined,
      taxExempt: body.taxExemption !== undefined,
      registerAllowsOpenPrice,
      giftCards: body.giftCards,
      loyalty: body.loyalty,
    });
    return { view: viewOf(priced, giftCardCents), baseCents: priced.netSalesCents };
  };
}

/**
 * GET /api/display/choice
 *
 * The tip the customer last picked on this register's display, for the register to apply to its sale.
 * The register polls this; it decides whether to take it.
 */
router.get('/choice', authenticate, requirePermission('orders', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const register = await resolveCallerRegister(req);
    res.json({ success: true, data: currentChoice(register.id) });
  } catch (error) {
    next(error);
  }
});

export default router;

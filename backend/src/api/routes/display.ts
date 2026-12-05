import { Router, Response, NextFunction } from 'express';
import { z } from 'zod';
import rateLimit from 'express-rate-limit';
import config from '../../config';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requirePermission } from '../middleware/authorize';
import { requireDisplayToken, type DisplayRequest } from '../middleware/displayAuth';
import { resolveCallerRegister } from '../middleware/registerContext';
import { ConflictError, ForbiddenError, UnprocessableEntityError, AuthenticationError } from '../../utils/errors';
import { asValidationError } from '../../utils/zod';
import db from '../../services/database';
import logger from '../../utils/logger';
import { runWithOrg } from '../../services/orgContext';
import { assertTenantAccess } from '../../services/platform/access';
import { checkEntitlement } from '../../services/platform/entitlements';
import { audit } from '../../services/audit';
import { isFeatureOn } from '../../services/features';
import { toCents } from '../../services/pricing';
import { donationRequestSchema } from '../../services/donations';
import { priceCart, pricingActor, taxExemptionSchema, giftCardSalesSchema, type PricedCart } from '../../services/cartPricing';
import { DEFAULT_TIP_PRESETS_BPS, customTipCapCents, resolveTipCents, tipRequestSchema } from '../../services/tips';
import { CUSTOMER_ID_PATTERN } from '../../services/membershipBenefits';
import { loyaltyRequestSchema } from '../../loyalty';
import { redeemDisplayCode } from '../../services/customerDisplays';
import {
  applyDisplayTip,
  currentChoice,
  EMPTY_VIEW,
  getStoredState,
  setCart,
  snapshotFor,
  subscribe,
  type DisplayCartView,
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
/** How often a stream re-reads the stored sale, so an update written through another instance reaches it. */
const SYNC_MS = 2_000;
const TIP_ATTEMPTS_PER_WINDOW = 30;

/** A revoked display, or an org whose subscription is revoked, must not keep an open stream alive. */
export async function streamMayContinue(row: { revokedAt?: unknown } | null, orgId: string): Promise<boolean> {
  if (!row || row.revokedAt != null) return false;
  return (await checkEntitlement(orgId, false)).allow;
}

const pairSchema = z.object({ code: z.string().trim().min(1, 'A pairing code is required') });

router.post('/pair', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { code } = pairSchema.parse(req.body);
    // The host and subscription are checked before the code is spent, so a refused caller burns nothing.
    const result = await redeemDisplayCode(db.getAdapter(), code, (orgId) => assertTenantAccess(req, orgId));
    if (result === 'unknown') throw new AuthenticationError('That pairing code is not valid');
    if (result === 'expired') throw new AuthenticationError('That pairing code has expired');
    if (result === 'already_redeemed') throw new AuthenticationError('That pairing code has already been used');
    if (result === 'retired') throw new UnprocessableEntityError('That register has been retired');

    logger.info(`Customer display ${result.display.id} paired to register ${result.display.registerId}`);
    // No session: the paired display's org is the one this audit row belongs to.
    await runWithOrg(String(result.display.orgId), () =>
      audit(req, {
        action: 'create',
        entity: 'customer_display',
        entityId: String(result.display.id),
        after: { registerId: result.display.registerId, isTouch: result.display.isTouch, enrolled: true },
      })
    );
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
    let unsubscribe = (): void => undefined;
    let refresh = async (): Promise<void> => undefined;
    const finish = (): void => {
      if (closed) return;
      closed = true;
      clearInterval(keepalive);
      clearInterval(sync);
      unsubscribe();
      res.end();
    };
    // Also catches a revocation made on another instance, and a subscription that has lapsed since the
    // stream opened: both are checked on every tick.
    const keepalive = setInterval(() => {
      void db
        .getAdapter()
        .getCustomerDisplayById(display.id)
        .then(async (row) => {
          if (!(await streamMayContinue(row, display.orgId))) finish();
          else res.write(': keepalive\n\n');
        })
        .catch((error: unknown) => logger.warn('Display keepalive check failed', error));
    }, KEEPALIVE_MS);
    const sync = setInterval(() => {
      refresh().catch((error: unknown) => logger.warn('Display state check failed', error));
    }, SYNC_MS);
    req.on('close', finish);

    let subscription: Awaited<ReturnType<typeof subscribe>>;
    try {
      subscription = await subscribe(display.registerId, {
        displayId: display.id,
        isTouch: display.isTouch,
        push: (snapshot) => {
          if (!closed) res.write(`event: snapshot\ndata: ${JSON.stringify({ ...snapshot, branding })}\n\n`);
        },
        close: finish,
      });
    } catch (error) {
      finish();
      throw error;
    }
    ({ unsubscribe, refresh } = subscription);
    if (closed) unsubscribe();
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
 * the shop offers, a custom amount has to be allowed and within the shop's cap, and the cents come from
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
    const stored = await getStoredState(display.registerId);
    if (!stored || stored.snapshot.lines.length === 0 || stored.snapshot.paymentStatus !== 'cart') {
      throw new ConflictError('There is no sale waiting for a tip');
    }
    // Same rules as checkout: an offered preset, or an allowed custom amount within the admin's cap.
    const tipCents = resolveTipCents(tip, stored.baseCents, settings as Parameters<typeof resolveTipCents>[2]);
    const { snapshot } = stored;
    const view: DisplayCartView = {
      lines: snapshot.lines,
      subtotalCents: snapshot.subtotalCents,
      discountCents: snapshot.discountCents,
      taxCents: snapshot.taxCents,
      tipCents,
      // The tip is added after tax, so swapping it changes the total by exactly the difference.
      totalCents: snapshot.totalCents - snapshot.tipCents + tipCents,
    };
    if (!(await applyDisplayTip(display.registerId, stored, tip, view))) {
      throw new ConflictError('The sale changed; please choose again');
    }
    res.json({ success: true, data: { tipCents: view.tipCents } });
  } catch (error) {
    next(asValidationError(error));
  }
});

const cartSchema = z.object({
  items: z.array(quoteItemSchema).max(200).default([]),
  giftCards: giftCardSalesSchema.default([]),
  donation: donationRequestSchema.optional(),
  appliedDiscounts: z.array(appliedDiscountSchema).max(50).default([]),
  tip: tipRequestSchema.optional(),
  taxExemption: taxExemptionSchema.optional(),
  loyalty: loyaltyRequestSchema.optional(),
  customerId: z.string().regex(CUSTOMER_ID_PATTERN).optional(),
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
    maxCustomCents: customTipCapCents(settings, baseCents),
  };
}

/** What a read-only display would show now, for the register to relay to a screen in its own browser. */
async function mirrorOf(registerId: string) {
  return { ...(await snapshotFor(registerId, false)), branding: await brandingOf() };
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
    const requestedAt = Date.now();
    const register = await resolveCallerRegister(req);
    const hasSale = body.items.length + body.giftCards.length > 0 || body.donation !== undefined;
    if (!hasSale) {
      await setCart(register.id, { view: EMPTY_VIEW, prompt: null, paymentStatus: body.paymentStatus === 'paid' ? 'paid' : 'idle', baseCents: 0, requestedAt });
      res.json({ success: true, data: await mirrorOf(register.id) });
      return;
    }

    const { view, baseCents } = await priceForDisplay(req, body, register.allowOpenPrice);
    const prompt = body.paymentStatus === 'cart' ? await promptFor(baseCents, body.tip !== undefined) : null;
    await setCart(register.id, { view, prompt, paymentStatus: body.paymentStatus, baseCents, requestedAt });
    res.json({ success: true, data: await mirrorOf(register.id) });
  } catch (error) {
    next(asValidationError(error));
  }
});

async function priceForDisplay(req: AuthRequest, body: CartBody, registerAllowsOpenPrice: boolean): Promise<{ view: DisplayCartView; baseCents: number }> {
  const priced = await priceCart(body.items, body.appliedDiscounts, pricingActor(req.user), {
    tip: body.tip,
    taxExempt: body.taxExemption !== undefined,
    registerAllowsOpenPrice,
    giftCards: body.giftCards,
    donation: body.donation,
    loyalty: body.loyalty,
    customerId: body.customerId,
  });
  return { view: viewOf(priced, body.giftCards.map((sale) => sale.amountCents)), baseCents: priced.netSalesCents };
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
    res.json({ success: true, data: await currentChoice(register.id) });
  } catch (error) {
    next(error);
  }
});

export default router;

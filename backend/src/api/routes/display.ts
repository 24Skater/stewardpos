import { Router, Response, NextFunction } from 'express';
import { z } from 'zod';
import { authenticate, AuthRequest, DEFAULT_ORG_ID } from '../middleware/auth';
import { requirePermission } from '../middleware/authorize';
import { requireDisplayToken, type DisplayRequest } from '../middleware/displayAuth';
import { resolveCallerRegister } from '../middleware/registerContext';
import {
  AuthenticationError,
  ForbiddenError,
  NotFoundError,
  UnprocessableEntityError,
  ValidationError,
} from '../../utils/errors';
import db from '../../services/database';
import { audit } from '../../services/audit';
import { isFeatureOn } from '../../services/features';
import { issueDisplayCode, redeemDisplayCode } from '../../services/customerDisplays';
import { modifierOptionIds, giftCardSalesSchema, pricingActor, taxExemptionSchema, NOTES_MAX } from '../../services/cartPricing';
import { tipRequestSchema } from '../../services/tips';
import { loyaltyRequestSchema } from '../../loyalty';
import { closeDisplay, currentTip, refreshDisplay, setTip, subscribe, updateCart, type DisplayView } from '../../services/displayHub';
import type { CustomerDisplay } from '../../adapters/db/customerDisplays';
import logger from '../../utils/logger';

/**
 * Customer-facing display.
 *
 * Display token (`X-Display-Token`, no user session) reaches exactly two routes:
 *   GET  /api/display/stream   server-sent events: the register's priced cart, tip prompt, thank-you
 *   POST /api/display/tip      { presetBps } | { amountCents }, only when tips are on and the display is touch
 * Register (signed-in till):
 *   PUT  /api/display/cart     the cart; the server prices it, client totals are never read
 *   GET  /api/display/tip      the tip the customer chose, to apply before tender
 * Admin (`registers` permission):
 *   GET/POST /api/display/devices, PATCH/DELETE /api/display/devices/:id
 * Unauthenticated: POST /api/display/pair { code } returns the token once (rate limited in app.ts).
 *
 * Off until settings.features.customerDisplay is on.
 */

const router = Router();

/** SSE comment line that keeps proxies from closing an idle stream. */
const HEARTBEAT_MS = 25_000;

const cartSchema = z.object({
  items: z
    .array(
      z.object({
        productId: z.string(),
        variantId: z.string().optional(),
        quantity: z.number().int().min(1),
        notes: z.string().max(NOTES_MAX).optional(),
        modifierOptionIds: modifierOptionIds.optional(),
        openPriceCents: z.number().int().min(1).optional(),
      })
    )
    .max(500)
    .default([]),
  giftCards: giftCardSalesSchema.default([]),
  appliedDiscounts: z.array(z.record(z.string(), z.unknown())).default([]),
  taxExemption: taxExemptionSchema.optional(),
  loyalty: loyaltyRequestSchema.optional(),
  paymentStatus: z.enum(['idle', 'paying', 'paid']).default('idle'),
});

const pairSchema = z.object({ code: z.string().trim().min(1, 'A pairing code is required').max(32) });
// Accepts a UUID with or without dashes (SQLite ids), and rejects anything else before it reaches a query.
const idSchema = z.string().regex(/^[0-9a-fA-F-]{32,36}$/, 'That is not a valid id');
const createDeviceSchema = z.object({ registerId: idSchema, isTouch: z.boolean().default(false) });
const updateDeviceSchema = z.object({ isTouch: z.boolean() });

function parse<S extends z.ZodType>(schema: S, body: unknown): z.output<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0].message);
  return parsed.data;
}

async function requireFeature(): Promise<void> {
  const settings = await db.getAdapter().getSettings();
  if (!isFeatureOn(settings, 'customerDisplay')) throw new ForbiddenError('The customer display is not enabled for this store');
}

/**
 * The register a till session speaks for, trusting only what is verified. A paired till's
 * `X-Register-Token` is checked by `resolveCallerRegister`. A bare `X-Register-Id` is never believed
 * (any cashier could name another till), and the lowest-numbered-register fallback is safe only when
 * the org has a single active register.
 */
async function resolveDisplayRegister(req: AuthRequest): Promise<{ id: string; allowOpenPrice: boolean }> {
  const orgId = req.orgId ?? DEFAULT_ORG_ID;
  if (req.headers['x-register-token']) {
    const register = await resolveCallerRegister(req);
    return { id: register.id, allowOpenPrice: register.allowOpenPrice };
  }
  const active = await db.getAdapter().getRegisters({ orgId, status: 'active' });
  if (active.length !== 1) {
    throw new ValidationError('Pair this till (Registers, pairing code) so the customer display knows which register it is');
  }
  return { id: String(active[0].id), allowOpenPrice: Boolean(active[0].allowOpenPrice) };
}

/** Whether a stream's display is still entitled to data: not revoked, register not retired, feature on. */
async function displayStillValid(display: CustomerDisplay): Promise<boolean> {
  const adapter = db.getAdapter();
  const [current, register, settings] = await Promise.all([
    adapter.getCustomerDisplay(display.orgId, display.id),
    adapter.getRegisterById(display.registerId),
    adapter.getSettings(),
  ]);
  return Boolean(current && current.revokedAt == null && register && register.status !== 'retired' && isFeatureOn(settings, 'customerDisplay'));
}

/** What the admin screen may see of a display: never a hash or prefix. */
function deviceToWire(display: CustomerDisplay) {
  return {
    id: display.id,
    registerId: display.registerId,
    isTouch: display.isTouch,
    paired: display.enrolledAt != null,
    pairingExpiresAt: display.enrolledAt == null ? display.pairingExpiresAt : null,
    createdAt: display.createdAt,
  };
}

router.post('/pair', async (req, res: Response, next: NextFunction) => {
  try {
    await requireFeature();
    const { code } = parse(pairSchema, req.body);
    const result = await redeemDisplayCode(db.getAdapter(), code);
    if (result === 'unknown') throw new AuthenticationError('That pairing code is not valid');
    if (result === 'expired') throw new AuthenticationError('That pairing code has expired');
    if (result === 'already_redeemed') throw new AuthenticationError('That pairing code has already been used');
    if (result === 'retired') throw new UnprocessableEntityError('That register has been retired');
    logger.info(`Customer display ${result.display.id} paired`);
    // No user on this request, like register pairing: the audit row records the device, not a person.
    await audit(req as AuthRequest, {
      action: 'update',
      entity: 'customer_display',
      entityId: result.display.id,
      after: { paired: true, registerId: result.display.registerId },
    });
    res.status(201).json({ success: true, data: { token: result.token, isTouch: result.display.isTouch } });
  } catch (error) {
    next(error);
  }
});

function sseSend(res: Response, view: DisplayView): void {
  res.write(`data: ${JSON.stringify(view)}\n\n`);
}

router.get('/stream', requireDisplayToken, async (req: DisplayRequest, res: Response, next: NextFunction) => {
  try {
    await requireFeature();
    const display = req.display as CustomerDisplay;

    res.status(200).set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();

    let closed = false;
    let unsubscribe: (() => void) | null = null;
    const heartbeat = setInterval(() => {
      res.write(': ping\n\n');
      // Revocation, a retired register or the feature being switched off end the stream within one beat.
      displayStillValid(display)
        .then((valid) => valid || res.end())
        .catch((error: unknown) => logger.warn('Could not re-check a customer display', error));
    }, HEARTBEAT_MS);
    const cleanup = (): void => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      unsubscribe?.();
    };
    // `close` fires on a client disconnect and after our own `end()`, so both paths clean up.
    res.on('close', cleanup);

    const detach = await subscribe(
      { orgId: display.orgId, registerId: display.registerId },
      { displayId: display.id, isTouch: display.isTouch, send: (view) => !closed && sseSend(res, view), close: () => res.end() }
    );
    if (closed) detach();
    else unsubscribe = detach;
  } catch (error) {
    if (res.headersSent) res.end();
    else next(error);
  }
});

router.post('/tip', requireDisplayToken, async (req: DisplayRequest, res: Response, next: NextFunction) => {
  try {
    await requireFeature();
    const display = req.display as CustomerDisplay;
    if (!display.isTouch) throw new ForbiddenError('This display cannot take a tip');
    const tip = parse(tipRequestSchema, req.body);
    const chosen = await setTip({ orgId: display.orgId, registerId: display.registerId }, tip);
    res.json({ success: true, data: { tip: chosen } });
  } catch (error) {
    next(error);
  }
});

router.put('/cart', authenticate, requirePermission('orders', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    await requireFeature();
    const body = parse(cartSchema, req.body);
    const register = await resolveDisplayRegister(req);
    const { view, tip } = await updateCart(
      { orgId: req.orgId ?? DEFAULT_ORG_ID, registerId: register.id, allowOpenPrice: register.allowOpenPrice },
      {
        items: body.items,
        giftCards: body.giftCards,
        appliedDiscounts: body.appliedDiscounts as never,
        taxExempt: body.taxExemption !== undefined,
        loyalty: body.loyalty,
        paymentStatus: body.paymentStatus,
      },
      pricingActor(req.user)
    );
    res.json({ success: true, data: { view, tip } });
  } catch (error) {
    next(error);
  }
});

router.get('/tip', authenticate, requirePermission('orders', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    await requireFeature();
    const register = await resolveDisplayRegister(req);
    res.json({ success: true, data: { tip: currentTip({ orgId: req.orgId ?? DEFAULT_ORG_ID, registerId: register.id }) } });
  } catch (error) {
    next(error);
  }
});

router.get('/devices', authenticate, requirePermission('registers', 'read'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const registerId = req.query.registerId === undefined ? undefined : parse(idSchema, req.query.registerId);
    const displays = await db.getAdapter().listCustomerDisplays(req.orgId ?? DEFAULT_ORG_ID, registerId);
    res.json({ success: true, data: displays.map(deviceToWire) });
  } catch (error) {
    next(error);
  }
});

router.post('/devices', authenticate, requirePermission('registers', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    await requireFeature();
    const body = parse(createDeviceSchema, req.body);
    const result = await issueDisplayCode(db.getAdapter(), req.orgId ?? DEFAULT_ORG_ID, body.registerId, {
      isTouch: body.isTouch,
      userId: req.user?.id ?? null,
    });
    if (result === 'register_not_found') throw new NotFoundError('Register');
    if (result === 'retired') throw new UnprocessableEntityError('A retired register cannot have a display');

    await audit(req, {
      action: 'create',
      entity: 'customer_display',
      entityId: result.display.id,
      after: { registerId: body.registerId, isTouch: body.isTouch },
    });
    res.status(201).json({
      success: true,
      data: { ...deviceToWire(result.display), code: result.code, formattedCode: result.formattedCode },
      message: 'Save this code now. It will not be shown again.',
    });
  } catch (error) {
    next(error);
  }
});

router.patch('/devices/:id', authenticate, requirePermission('registers', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { isTouch } = parse(updateDeviceSchema, req.body);
    const display = await db.getAdapter().setCustomerDisplayTouch(req.orgId ?? DEFAULT_ORG_ID, parse(idSchema, req.params.id), isTouch);
    if (!display) throw new NotFoundError('Display');
    refreshDisplay(display.id, display.isTouch);
    await audit(req, { action: 'update', entity: 'customer_display', entityId: display.id, after: { isTouch } });
    res.json({ success: true, data: deviceToWire(display) });
  } catch (error) {
    next(error);
  }
});

router.delete('/devices/:id', authenticate, requirePermission('registers', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const display = await db.getAdapter().revokeCustomerDisplay(req.orgId ?? DEFAULT_ORG_ID, parse(idSchema, req.params.id), req.user?.id ?? null, Date.now());
    if (!display) throw new NotFoundError('Display');
    closeDisplay(display.id);
    await audit(req, { action: 'delete', entity: 'customer_display', entityId: display.id, after: { revoked: true } });
    res.json({ success: true });
  } catch (error) {
    next(error);
  }
});

export default router;

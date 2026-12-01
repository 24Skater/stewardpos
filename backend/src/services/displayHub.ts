import db from './database';
import { isFeatureOn } from './features';
import { priceCart, type CartLine, type PricingActor, type PricedCart } from './cartPricing';
import { resolveTipCents, type TipRequest } from './tips';
import { toCents } from './pricing';
import { ValidationError, ConflictError } from '../utils/errors';
import type { AppliedDiscountRequest } from './discountPricing';
import type { loyaltyRequestSchema } from '../loyalty';
import type { z } from 'zod';

/**
 * What the customer-facing display shows, held in memory per register.
 *
 * The register pushes its cart (`updateCart`); the server prices it with `priceCart` and fans the
 * result out to every display subscribed to THAT register, keyed by org and register so one
 * register's stream can never carry another's cart. Everything sent is derived from the server's
 * own pricing: no client total, no settings, no credentials, no customer details.
 *
 * shortcut: state and subscribers live in this process, so a second API instance would not see
 * them; move to Postgres LISTEN/NOTIFY or Redis before running more than one instance.
 */

/** How long the thank-you screen stays before the display goes back to idle. */
export const THANK_YOU_MS = 8000;

/** Open streams one display token may hold (a reload briefly overlaps with the old one). */
export const MAX_STREAMS_PER_DISPLAY = 2;

export type PaymentStatus = 'idle' | 'paying' | 'paid';

export interface DisplayLine {
  name: string;
  quantity: number;
  lineTotalCents: number;
}

export interface TipPrompt {
  presets: { bps: number; cents: number }[];
  allowCustom: boolean;
  selectedCents: number;
}

export interface DisplayView {
  lines: DisplayLine[];
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  tipCents: number;
  totalCents: number;
  tipPrompt: TipPrompt | null;
  paymentStatus: PaymentStatus;
  thankYou: boolean;
  /** Public branding only. */
  brand: { storeName: string | null; logoUrl: string | null };
}

export interface CartInput {
  items: CartLine[];
  giftCards: { amountCents: number }[];
  appliedDiscounts: AppliedDiscountRequest[];
  taxExempt?: boolean;
  loyalty?: z.infer<typeof loyaltyRequestSchema>;
  paymentStatus: PaymentStatus;
}

export interface RegisterContext {
  orgId: string;
  registerId: string;
  allowOpenPrice: boolean;
}

interface Brand {
  storeName: string | null;
  logoUrl: string | null;
}

interface RegisterState {
  input: CartInput | null;
  priced: PricedCart | null;
  tip: TipRequest | null;
  tipsOn: boolean;
  presetsBps: number[];
  allowCustom: boolean;
  brand: Brand;
  settings: Parameters<typeof resolveTipCents>[2];
  /** Who rang the cart and whether the till may open-price, kept so a tip reprices the same way. */
  actor: PricingActor;
  allowOpenPrice: boolean;
  thankYouUntil: number;
  timer: NodeJS.Timeout | null;
}

export interface DisplaySubscriber {
  displayId: string;
  isTouch: boolean;
  send: (view: DisplayView) => void;
  close: () => void;
}

const states = new Map<string, RegisterState>();
const subscribers = new Map<string, Set<DisplaySubscriber>>();

const keyOf = (ctx: Pick<RegisterContext, 'orgId' | 'registerId'>): string => `${ctx.orgId}:${ctx.registerId}`;

async function readBrand(): Promise<{ brand: Brand; settings: RegisterState['settings'] }> {
  const settings = (await db.getAdapter().getSettings()) as Record<string, unknown> | null;
  return {
    brand: {
      storeName: typeof settings?.storeName === 'string' ? settings.storeName : null,
      logoUrl: typeof settings?.logoUrl === 'string' ? settings.logoUrl : null,
    },
    settings: settings as RegisterState['settings'],
  };
}

function emptyState(brand: Brand, settings: RegisterState['settings'], actor: PricingActor, allowOpenPrice: boolean): RegisterState {
  const cfg = (settings as { config?: { tipPresetsBps?: number[]; tipAllowCustom?: boolean } } | null)?.config;
  return {
    input: null,
    priced: null,
    tip: null,
    tipsOn: isFeatureOn(settings, 'tips'),
    presetsBps: cfg?.tipPresetsBps ?? [1500, 1800, 2000],
    allowCustom: cfg?.tipAllowCustom !== false,
    brand,
    settings,
    actor,
    allowOpenPrice,
    thankYouUntil: 0,
    timer: null,
  };
}

/** The view one display gets. A tip prompt exists only for a touch display, with tips on, mid-sale. */
export function buildView(state: RegisterState | undefined, isTouch: boolean, brandFallback: Brand): DisplayView {
  const brand = state?.brand ?? brandFallback;
  const priced = state?.priced;
  const status = state?.input?.paymentStatus ?? 'idle';
  const thankYou = status === 'paid' && Date.now() < (state?.thankYouUntil ?? 0);
  if (!state || !priced || !state.input || (status === 'paid' && !thankYou)) {
    return { lines: [], subtotalCents: 0, discountCents: 0, taxCents: 0, tipCents: 0, totalCents: 0, tipPrompt: null, paymentStatus: 'idle', thankYou: false, brand };
  }

  const lines: DisplayLine[] = [
    ...priced.items.map((line) => ({ name: line.nameSnapshot, quantity: line.quantity, lineTotalCents: toCents(line.lineTotal) })),
    ...state.input.giftCards.map((card) => ({ name: 'Gift card', quantity: 1, lineTotalCents: card.amountCents })),
  ];
  const canTip = state.tipsOn && isTouch && status === 'idle';
  const tipPrompt: TipPrompt | null = canTip
    ? {
        presets: state.presetsBps.map((bps) => ({ bps, cents: resolveTipCents({ presetBps: bps }, priced.netSalesCents, state.settings) })),
        allowCustom: state.allowCustom,
        selectedCents: toCents(priced.tip),
      }
    : null;

  return {
    lines,
    subtotalCents: toCents(priced.subtotal),
    discountCents: toCents(priced.discountTotal),
    taxCents: toCents(priced.taxTotal),
    tipCents: toCents(priced.tip),
    totalCents: toCents(priced.total),
    tipPrompt,
    paymentStatus: status,
    thankYou,
    brand,
  };
}

function broadcast(ctx: Pick<RegisterContext, 'orgId' | 'registerId'>): void {
  const key = keyOf(ctx);
  const state = states.get(key);
  for (const sub of subscribers.get(key) ?? []) {
    sub.send(buildView(state, sub.isTouch, state?.brand ?? { storeName: null, logoUrl: null }));
  }
}

async function price(allowOpenPrice: boolean, input: CartInput, actor: PricingActor, tip: TipRequest | null): Promise<PricedCart> {
  return priceCart(input.items, input.appliedDiscounts, actor, {
    tip: tip ?? undefined,
    taxExempt: input.taxExempt,
    registerAllowsOpenPrice: allowOpenPrice,
    giftCards: input.giftCards,
    loyalty: input.loyalty,
  });
}

/**
 * Operations on one register run one at a time, in arrival order. Each reads state, awaits pricing,
 * then writes; without this a slow tip could overwrite a newer "paying" cart, a cart push could drop a
 * tip chosen while it was pricing, and an older push could land after a newer one.
 */
const locks = new Map<string, Promise<unknown>>();
function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (locks.get(key) ?? Promise.resolve()).catch(() => undefined).then(fn);
  locks.set(key, run);
  const release = (): void => {
    if (locks.get(key) === run) locks.delete(key);
  };
  run.then(release, release);
  return run;
}

/** Register pushes its cart. Empty cart means idle. Returns the view a non-touch display would see and the chosen tip. */
export function updateCart(
  ctx: RegisterContext,
  input: CartInput,
  actor: PricingActor
): Promise<{ view: DisplayView; tip: TipRequest | null }> {
  return withLock(keyOf(ctx), () => updateCartLocked(ctx, input, actor));
}

async function updateCartLocked(
  ctx: RegisterContext,
  input: CartInput,
  actor: PricingActor
): Promise<{ view: DisplayView; tip: TipRequest | null }> {
  const key = keyOf(ctx);
  const previous = states.get(key);
  const isEmpty = input.items.length + input.giftCards.length === 0;
  // The register clears its cart the moment the sale completes; the thank-you must outlive that.
  if (isEmpty && previous && buildView(previous, false, previous.brand).thankYou) {
    return { view: buildView(previous, false, previous.brand), tip: null };
  }
  if (previous?.timer) clearTimeout(previous.timer);
  const { brand, settings } = await readBrand();
  const state = emptyState(brand, settings, actor, ctx.allowOpenPrice);

  if (!isEmpty) {
    // A chosen tip survives cart edits, unless tips were switched off or it no longer validates.
    let tip = state.tipsOn ? previous?.tip ?? null : null;
    let priced: PricedCart;
    try {
      priced = await price(ctx.allowOpenPrice, input, actor, tip);
    } catch (error) {
      if (input.paymentStatus === 'paid' && previous?.priced) {
        // The sale is done: thank the customer from the last good pricing rather than show nothing.
        priced = previous.priced;
      } else if (tip && error instanceof ValidationError) {
        tip = null;
        priced = await price(ctx.allowOpenPrice, input, actor, null);
      } else {
        throw error;
      }
    }
    state.input = input;
    state.priced = priced;
    state.tip = tip;
    if (input.paymentStatus === 'paid') {
      state.thankYouUntil = Date.now() + THANK_YOU_MS;
      state.tip = null;
      state.timer = setTimeout(() => {
        const current = states.get(key);
        if (current === state) {
          states.set(key, emptyState(current.brand, current.settings, current.actor, current.allowOpenPrice));
          broadcast(ctx);
        }
      }, THANK_YOU_MS);
      state.timer.unref();
    }
  }

  states.set(key, state);
  broadcast(ctx);
  return { view: buildView(state, false, brand), tip: state.tip };
}

/**
 * A touch display chose a tip. Priced again by the server, so the preset list, the tips switch and
 * the custom cap (a custom tip may not exceed the pre-tax sale) are enforced here, not in the
 * browser. A zero tip clears the choice.
 */
export function setTip(ctx: Pick<RegisterContext, 'orgId' | 'registerId'>, tip: TipRequest): Promise<TipRequest | null> {
  return withLock(keyOf(ctx), () => setTipLocked(ctx, tip));
}

const saleOpen = (s: RegisterState | undefined): s is RegisterState & { input: CartInput; priced: PricedCart } =>
  Boolean(s?.input && s.priced && s.input.paymentStatus === 'idle');

async function setTipLocked(ctx: Pick<RegisterContext, 'orgId' | 'registerId'>, tip: TipRequest): Promise<TipRequest | null> {
  const key = keyOf(ctx);
  const state = states.get(key);
  if (!saleOpen(state)) throw new ConflictError('There is no open sale to tip on');

  // Settings are read fresh, not from the cart push, so switching tips off takes effect at once.
  const { brand, settings } = await readBrand();
  const fresh = emptyState(brand, settings, state.actor, state.allowOpenPrice);
  if (!fresh.tipsOn) throw new ValidationError('Tips are not enabled');

  const clears = ('presetBps' in tip && tip.presetBps === 0) || ('amountCents' in tip && tip.amountCents === 0);
  const next = clears ? null : tip;
  // Checked here as well as inside priceCart: the preset list and custom switch are this route's trust boundary.
  resolveTipCents(next ?? undefined, state.priced.netSalesCents, settings);
  const priced = await price(state.allowOpenPrice, state.input, state.actor, next);
  if (next && 'amountCents' in next && next.amountCents > priced.netSalesCents) {
    throw new ValidationError('That tip is more than the sale');
  }

  // The sale must still be open and unchanged at the moment of writing, or a tip prompt could
  // reappear mid-tender.
  if (states.get(key) !== state || !saleOpen(states.get(key))) throw new ConflictError('The sale changed; choose the tip again');
  states.set(key, { ...state, priced, tip: next, settings, tipsOn: fresh.tipsOn, presetsBps: fresh.presetsBps, allowCustom: fresh.allowCustom, brand });
  broadcast(ctx);
  return next;
}

export function currentTip(ctx: Pick<RegisterContext, 'orgId' | 'registerId'>): TipRequest | null {
  return states.get(keyOf(ctx))?.tip ?? null;
}

/** Attach a display stream. Sends the current view at once; returns the cleanup the caller must run on close. */
export async function subscribe(ctx: Pick<RegisterContext, 'orgId' | 'registerId'>, sub: DisplaySubscriber): Promise<() => void> {
  const key = keyOf(ctx);
  const { brand } = await readBrand();
  const set = subscribers.get(key) ?? new Set<DisplaySubscriber>();
  // A token is one screen: a leaked or looping client may not hold unlimited streams. Oldest goes first.
  const mine = [...set].filter((s) => s.displayId === sub.displayId);
  for (const stale of mine.slice(0, Math.max(0, mine.length - (MAX_STREAMS_PER_DISPLAY - 1)))) {
    set.delete(stale);
    stale.close();
  }
  set.add(sub);
  subscribers.set(key, set);
  sub.send(buildView(states.get(key), sub.isTouch, brand));
  return () => {
    set.delete(sub);
    if (set.size === 0 && subscribers.get(key) === set) subscribers.delete(key);
  };
}

/** Drop every open stream of a display (revoked), or re-render it (touch switch changed). */
export function closeDisplay(displayId: string): void {
  for (const set of subscribers.values()) {
    for (const sub of [...set]) if (sub.displayId === displayId) sub.close();
  }
}

export function refreshDisplay(displayId: string, isTouch: boolean): void {
  for (const [key, set] of subscribers) {
    for (const sub of set) {
      if (sub.displayId !== displayId) continue;
      sub.isTouch = isTouch;
      sub.send(buildView(states.get(key), isTouch, states.get(key)?.brand ?? { storeName: null, logoUrl: null }));
    }
  }
}

export function subscriberCount(ctx: Pick<RegisterContext, 'orgId' | 'registerId'>): number {
  return subscribers.get(keyOf(ctx))?.size ?? 0;
}

/** Test seam. */
export function resetDisplayHub(): void {
  for (const state of states.values()) if (state.timer) clearTimeout(state.timer);
  states.clear();
  subscribers.clear();
}

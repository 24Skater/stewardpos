import crypto from 'crypto';
import type { TipRequest } from './tips';

/**
 * What each register's customer display is currently showing, and who is listening.
 *
 * shortcut: held in this process's memory, so a display must stream from the same instance that
 * received the register's cart; upgrade to a shared store or pub/sub if the API runs as several
 * instances. A restart empties it, which a display reads as idle until the register's next update.
 */

/** How long the thank-you screen stays up after a sale before the display goes idle. */
export const THANK_YOU_MS = 8000;

export type DisplayPaymentStatus = 'idle' | 'cart' | 'paying' | 'paid';

/** One line as the customer sees it. No cost, no margin, no staff, no ids. */
export interface DisplayLine {
  name: string;
  options: string[];
  quantity: number;
  unitPriceCents: number;
  totalCents: number;
}

/** The sale in progress, priced by the server. */
export interface DisplayCartView {
  lines: DisplayLine[];
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  tipCents: number;
  totalCents: number;
}

/** Tip choices a touch display may offer; amounts are what the server would charge for each. */
export interface DisplayTipPrompt {
  options: Array<{ presetBps: number; tipCents: number }>;
  allowCustom: boolean;
  maxCustomCents: number;
}

export interface DisplaySnapshot extends DisplayCartView {
  tipPrompt: DisplayTipPrompt | null;
  paymentStatus: DisplayPaymentStatus;
  thankYou: boolean;
}

/** Prices the stored cart with a tip, or with none. Throws a ValidationError for a tip the server refuses. */
export type DisplayRepricer = (tip: TipRequest | null) => Promise<{ view: DisplayCartView; baseCents: number }>;

interface RegisterDisplayState {
  view: DisplayCartView;
  prompt: DisplayTipPrompt | null;
  paymentStatus: DisplayPaymentStatus;
  reprice: DisplayRepricer | null;
  tip: TipRequest | null;
  /** A tip the customer picked, kept until the register applies it; `id` changes on every pick. */
  choice: { id: string; tip: TipRequest } | null;
  updatedAt: number;
  thankYouTimer: NodeJS.Timeout | null;
}

interface Listener {
  displayId: string;
  isTouch: boolean;
  push: (snapshot: DisplaySnapshot) => void;
  close: () => void;
}

export const EMPTY_VIEW: DisplayCartView = {
  lines: [],
  subtotalCents: 0,
  discountCents: 0,
  taxCents: 0,
  tipCents: 0,
  totalCents: 0,
};

const states = new Map<string, RegisterDisplayState>();
const listeners = new Map<string, Set<Listener>>();
const locks = new Map<string, Promise<void>>();

/** Most open streams one display may hold; a further one closes the oldest (a reconnect leaves the old socket half-open). */
export const MAX_STREAMS_PER_DISPLAY = 2;

/**
 * Runs `fn` after every earlier call for this register has settled, so a cart and a tip, each of which
 * reprices before it writes, cannot finish out of order. A failure rejects its own caller only.
 */
export function withRegisterLock<T>(registerId: string, fn: () => Promise<T>): Promise<T> {
  const run = (locks.get(registerId) ?? Promise.resolve()).then(fn);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  locks.set(registerId, tail);
  void tail.then(() => {
    if (locks.get(registerId) === tail) locks.delete(registerId);
  });
  return run;
}

export function snapshotFor(registerId: string, isTouch: boolean, now = Date.now()): DisplaySnapshot {
  const state = states.get(registerId);
  if (!state) return { ...EMPTY_VIEW, tipPrompt: null, paymentStatus: 'idle', thankYou: false };

  const thankYouLive = state.paymentStatus === 'paid' && now - state.updatedAt < THANK_YOU_MS;
  const paymentStatus = state.paymentStatus === 'paid' && !thankYouLive ? 'idle' : state.paymentStatus;
  return {
    ...state.view,
    tipPrompt: isTouch && paymentStatus === 'cart' ? state.prompt : null,
    paymentStatus,
    thankYou: thankYouLive,
  };
}

function emit(registerId: string): void {
  for (const listener of listeners.get(registerId) ?? []) {
    listener.push(snapshotFor(registerId, listener.isTouch));
  }
}

export interface CartUpdate {
  view: DisplayCartView;
  prompt: DisplayTipPrompt | null;
  paymentStatus: DisplayPaymentStatus;
  reprice: DisplayRepricer | null;
  /** The tip the register itself is carrying; the register is the authority on it. */
  tip: TipRequest | null;
}

/** The register reports its cart. An empty, unpaid cart returns the display to idle. */
export function setCart(registerId: string, update: CartUpdate): void {
  const previous = states.get(registerId);
  if (previous?.thankYouTimer) clearTimeout(previous.thankYouTimer);

  const hasSale = update.view.lines.length > 0;
  const state: RegisterDisplayState = {
    ...update,
    choice: hasSale ? (previous?.choice ?? null) : null,
    updatedAt: Date.now(),
    thankYouTimer: null,
  };
  if (update.paymentStatus === 'paid') {
    // The snapshot goes idle on its own after the thank-you; listeners need a push to notice.
    state.thankYouTimer = setTimeout(() => emit(registerId), THANK_YOU_MS + 50);
    state.thankYouTimer.unref();
  }
  states.set(registerId, state);
  emit(registerId);
}

export function getState(registerId: string): { reprice: DisplayRepricer | null; paymentStatus: DisplayPaymentStatus; hasSale: boolean } | null {
  const state = states.get(registerId);
  return state ? { reprice: state.reprice, paymentStatus: state.paymentStatus, hasSale: state.view.lines.length > 0 } : null;
}

/** The customer's tip pick, already validated and priced by the caller. Shown at once; the register applies it on its next poll. */
export function applyDisplayTip(registerId: string, tip: TipRequest, view: DisplayCartView): void {
  const state = states.get(registerId);
  if (!state) return;
  state.view = view;
  state.prompt = null;
  state.tip = tip;
  state.choice = { id: crypto.randomUUID(), tip };
  states.set(registerId, state);
  emit(registerId);
}

export function currentChoice(registerId: string): { id: string; tip: TipRequest } | null {
  return states.get(registerId)?.choice ?? null;
}

export function subscribe(registerId: string, listener: Listener): () => void {
  const set = listeners.get(registerId) ?? new Set<Listener>();
  const sameDisplay = [...set].filter((l) => l.displayId === listener.displayId);
  for (const old of sameDisplay.slice(0, Math.max(0, sameDisplay.length - (MAX_STREAMS_PER_DISPLAY - 1)))) {
    set.delete(old);
    old.close();
  }
  set.add(listener);
  listeners.set(registerId, set);
  listener.push(snapshotFor(registerId, listener.isTouch));
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(registerId);
  };
}

/** A revoked display stops receiving at once; its open streams are closed. */
export function dropDisplay(displayId: string): void {
  for (const set of listeners.values()) {
    for (const listener of [...set]) {
      if (listener.displayId === displayId) {
        set.delete(listener);
        listener.close();
      }
    }
  }
}

/** Tests only: forget every register and listener. */
export function resetDisplayHub(): void {
  for (const state of states.values()) if (state.thankYouTimer) clearTimeout(state.thankYouTimer);
  states.clear();
  listeners.clear();
  locks.clear();
}

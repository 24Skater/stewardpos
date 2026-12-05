import crypto from 'crypto';
import db from './database';
import type { TipRequest } from './tips';

/**
 * What each register's customer display is currently showing, and who is listening.
 *
 * The sale lives in the `display_states` table (one row per register), so a restart loses nothing and
 * a stream that connects or reconnects reads the current sale from the database. Only the list of open
 * streams is in this process's memory: an update pushes to the streams connected to this instance, and
 * each stream also re-reads the stored version on a short timer (see `subscribe`), which is how a
 * display connected to another instance catches up.
 */

/** How long the thank-you screen stays up after a sale before the display goes idle. */
export const THANK_YOU_MS = 8000;

/** Open streams one paired display may hold on this instance; a newer one closes the oldest. */
export const MAX_STREAMS_PER_DISPLAY = 2;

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

/** What is stored per register: the snapshot without the time-derived `thankYou` flag. */
export type StoredSnapshot = DisplayCartView & { tipPrompt: DisplayTipPrompt | null; paymentStatus: DisplayPaymentStatus };

export interface StoredDisplayState {
  version: number;
  updatedAt: number;
  snapshot: StoredSnapshot;
  /** Pre-tax, post-discount cents: what a preset tip is a percentage of and a custom tip is capped by. */
  baseCents: number;
  /** A tip the customer picked, kept until the register applies it; `id` changes on every pick. */
  choice: { id: string; tip: TipRequest } | null;
}

interface Listener {
  displayId: string;
  isTouch: boolean;
  push: (snapshot: DisplaySnapshot) => void;
  close: () => void;
  /** Version and shape last pushed, so a refresh sends only what changed. */
  lastVersion: number;
  lastKey: string;
}

export const EMPTY_VIEW: DisplayCartView = {
  lines: [],
  subtotalCents: 0,
  discountCents: 0,
  taxCents: 0,
  tipCents: 0,
  totalCents: 0,
};

const IDLE: StoredSnapshot = { ...EMPTY_VIEW, tipPrompt: null, paymentStatus: 'idle' };

const listeners = new Map<string, Set<Listener>>();

export async function getStoredState(registerId: string): Promise<StoredDisplayState | null> {
  const row = await db.getAdapter().getDisplayState(registerId);
  if (!row) return null;
  return {
    version: Number(row.version),
    updatedAt: Number(row.updatedAt),
    snapshot: row.snapshot as StoredSnapshot,
    baseCents: Number(row.baseCents),
    choice: (row.choice as StoredDisplayState['choice']) ?? null,
  };
}

/** What a display of this kind shows for a stored state; a paid sale reads as idle once the thank-you is over. */
export function buildSnapshot(state: StoredDisplayState | null, isTouch: boolean, now = Date.now()): DisplaySnapshot {
  const stored = state?.snapshot ?? IDLE;
  const thankYou = stored.paymentStatus === 'paid' && now - (state?.updatedAt ?? 0) < THANK_YOU_MS;
  const paymentStatus = stored.paymentStatus === 'paid' && !thankYou ? 'idle' : stored.paymentStatus;
  return { ...stored, tipPrompt: isTouch && paymentStatus === 'cart' ? stored.tipPrompt : null, paymentStatus, thankYou };
}

export async function snapshotFor(registerId: string, isTouch: boolean): Promise<DisplaySnapshot> {
  return buildSnapshot(await getStoredState(registerId), isTouch);
}

function pushIfChanged(listener: Listener, state: StoredDisplayState | null): void {
  const version = state?.version ?? 0;
  // A read that started before a newer one finished must not undo it.
  if (state && version < listener.lastVersion) return;
  const snapshot = buildSnapshot(state, listener.isTouch);
  const key = `${version}:${snapshot.paymentStatus}:${snapshot.thankYou}`;
  if (key === listener.lastKey) return;
  listener.lastVersion = version;
  listener.lastKey = key;
  listener.push(snapshot);
}

async function emit(registerId: string): Promise<void> {
  const set = listeners.get(registerId);
  if (!set?.size) return;
  const state = await getStoredState(registerId);
  for (const listener of [...set]) pushIfChanged(listener, state);
}

export interface CartUpdate {
  view: DisplayCartView;
  prompt: DisplayTipPrompt | null;
  paymentStatus: DisplayPaymentStatus;
  baseCents: number;
  /** When the register's request began; an older report never replaces a newer stored one. */
  requestedAt: number;
}

/** The register reports its cart. An empty, unpaid cart returns the display to idle. */
export async function setCart(registerId: string, update: CartUpdate): Promise<void> {
  const snapshot: StoredSnapshot = { ...update.view, tipPrompt: update.prompt, paymentStatus: update.paymentStatus };
  await db.getAdapter().saveDisplayState({
    registerId,
    snapshot,
    baseCents: update.baseCents,
    hasSale: update.view.lines.length > 0,
    updatedAt: update.requestedAt,
  });
  await emit(registerId);
}

/**
 * The customer's tip pick, already validated and priced by the caller against `expected`. Stored only if
 * the sale has not changed since; returns false when it has, so the display can try again.
 */
export async function applyDisplayTip(
  registerId: string,
  expected: StoredDisplayState,
  tip: TipRequest,
  view: DisplayCartView
): Promise<boolean> {
  const saved = await db.getAdapter().saveDisplayTipChoice(registerId, expected.version, {
    snapshot: { ...view, tipPrompt: null, paymentStatus: expected.snapshot.paymentStatus },
    choice: { id: crypto.randomUUID(), tip },
    updatedAt: Date.now(),
  });
  if (saved) await emit(registerId);
  return saved;
}

export async function currentChoice(registerId: string): Promise<StoredDisplayState['choice']> {
  return (await getStoredState(registerId))?.choice ?? null;
}

/**
 * Registers a stream and sends it the stored snapshot. `refresh` re-reads the stored version and pushes
 * only if it changed (or the thank-you ran out); the stream calls it on a timer, which is how an update
 * written through another API instance reaches this one.
 */
export async function subscribe(
  registerId: string,
  listener: Pick<Listener, 'displayId' | 'isTouch' | 'push' | 'close'>
): Promise<{ unsubscribe: () => void; refresh: () => Promise<void> }> {
  const entry: Listener = { ...listener, lastVersion: -1, lastKey: '' };
  const set = listeners.get(registerId) ?? new Set<Listener>();
  // shortcut: the cap is per instance, not cluster-wide; upgrade if displays are load balanced across instances.
  // A Set iterates oldest first, so a reconnecting display evicts its own stalest stream and is never locked out.
  const own = [...set].filter((existing) => existing.displayId === entry.displayId);
  for (const stale of own.slice(0, Math.max(0, own.length - MAX_STREAMS_PER_DISPLAY + 1))) {
    set.delete(stale);
    stale.close();
  }
  set.add(entry);
  listeners.set(registerId, set);
  const unsubscribe = (): void => {
    set.delete(entry);
    if (set.size === 0 && listeners.get(registerId) === set) listeners.delete(registerId);
  };
  const refresh = async (): Promise<void> => pushIfChanged(entry, await getStoredState(registerId));
  try {
    await refresh();
  } catch (error) {
    unsubscribe();
    throw error;
  }
  return { unsubscribe, refresh };
}

function closeWhere(matches: (listener: Listener) => boolean): void {
  for (const set of listeners.values()) {
    for (const listener of [...set]) {
      if (matches(listener)) {
        set.delete(listener);
        listener.close();
      }
    }
  }
}

/** A revoked display stops receiving at once; its open streams are closed. */
export function dropDisplay(displayId: string): void {
  closeWhere((listener) => listener.displayId === displayId);
}

/** After an admin data reset every pairing is gone: close every open stream on this instance. */
export function closeAllDisplays(): void {
  closeWhere(() => true);
}

/** Tests only: forget every open stream. The stored sales are the database's to reset. */
export function resetDisplayHub(): void {
  listeners.clear();
}

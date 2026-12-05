import { ApiClientError } from '@/lib/api-client';
import { ordersApi } from '@/lib/api';
import type { CreateOrderRequest, Order } from '@/lib/api/types';
import { getSelectedRegisterId } from '@/lib/register-device';
import { logger } from '@/lib/logger';
import { SALE_QUEUE_STORE, inTx } from './catalogCache';
import { isNetworkError } from './cachedFetch';
import { currentIdentity } from './identity';
import { reportServerReachable } from './reachability';

/**
 * Sales rung up with no connection (T-42).
 *
 * An entry is the order request plus who made it and when. It carries no trusted price:
 * `shownTotalCents` is only what the cashier saw, so the server can flag a difference after it
 * reprices. Entries live in their own IndexedDB store, which logout and org change never clear.
 */
export const QUEUE_EVENT = 'steward-sale-queue';
const LAST_SYNC_KEY = 'offline_last_sync';

export interface QueuedSale {
  /** Client UUID; the server returns the first order for a key it has seen. */
  idempotencyKey: string;
  orgId: string;
  userId: string;
  registerId: string | null;
  offlineCreatedAt: number;
  shownTotalCents: number;
  request: CreateOrderRequest;
  /** Set when the server refused the sale; it stays queued for a manager to deal with. */
  rejection?: { status: number; code?: string; message: string; at: number };
}

export interface SyncResult {
  sent: number;
  flagged: number;
  /** True when the server could not be reached (or erred), so the rest waits for the next try. */
  stopped: boolean;
}

/** What `placeOrder` resolves with when the sale was queued instead of saved. */
export interface QueuedMarker {
  queued: true;
  idempotencyKey: string;
}

export function isQueuedMarker(result: Order | QueuedMarker): result is QueuedMarker {
  return (result as QueuedMarker).queued === true;
}

/** Thrown when a sale cannot be taken offline; the message is for the cashier. */
export class OfflineRefusedError extends Error {}

function notify(): void {
  window.dispatchEvent(new Event(QUEUE_EVENT));
}

async function readAll(): Promise<QueuedSale[]> {
  return (await inTx<QueuedSale[]>([SALE_QUEUE_STORE], 'readonly', (tx) => tx.objectStore(SALE_QUEUE_STORE).getAll())) ?? [];
}

async function put(entry: QueuedSale): Promise<void> {
  await inTx([SALE_QUEUE_STORE], 'readwrite', (tx) => {
    tx.objectStore(SALE_QUEUE_STORE).put(entry);
  });
}

async function remove(key: string): Promise<void> {
  await inTx([SALE_QUEUE_STORE], 'readwrite', (tx) => {
    tx.objectStore(SALE_QUEUE_STORE).delete(key);
  });
}

/** The signed-in org's queued sales, oldest first. Other orgs' entries stay put and are not listed. */
export async function listQueue(): Promise<QueuedSale[]> {
  const id = currentIdentity();
  if (!id) return [];
  return (await readAll()).filter((e) => e.orgId === id.orgId).sort((a, b) => a.offlineCreatedAt - b.offlineCreatedAt);
}

/** How many sales are waiting (including refused ones) for the signed-in org. T-43 gates close on this. */
export async function queueCount(): Promise<number> {
  return (await listQueue()).length;
}

/** When a sync pass last reached the server, as epoch ms, or null if never. */
export function lastSyncAt(): number | null {
  const raw = localStorage.getItem(LAST_SYNC_KEY);
  return raw ? Number(raw) : null;
}

function dollarsToCents(dollars: number): number {
  return Math.round(dollars * 100);
}

/**
 * Why this sale cannot be taken offline, or null when it can.
 *
 * Cash, Zelle and other manual tenders are fine. Card is never allowed: it is only legal when the
 * terminal adapter reports offline support, and neither the manual nor the Stripe adapter does.
 * Anything that needs a live balance is refused; a gift card only up to the store's offline cap.
 */
export function offlineSaleRefusal(request: CreateOrderRequest, giftCardCapCents = 0): string | null {
  const methods = [request.paymentMethod.toLowerCase(), ...(request.payments ?? []).map((p) => p.method)];
  if (methods.includes('card')) return 'Card payments need a connection. Take cash or another payment type, or wait until you are back online.';
  if (methods.includes('store_credit') || methods.includes('membership_credit')) {
    return 'Store credit and membership credit need a live balance, so they cannot be used offline.';
  }
  if (request.loyalty) return 'Loyalty points need a live balance, so they cannot be redeemed offline.';
  if (request.giftCards?.length) return 'Selling gift cards needs a connection.';
  const giftCents = (request.payments ?? []).filter((p) => p.method === 'gift_card').reduce((n, p) => n + dollarsToCents(p.amount), 0);
  if (giftCents > giftCardCapCents) {
    return giftCardCapCents > 0
      ? `Gift cards can cover at most $${(giftCardCapCents / 100).toFixed(2)} of an offline sale.`
      : 'Gift cards cannot be used offline.';
  }
  return null;
}

/** Store the sale for later. Throws OfflineRefusedError when it may not be taken offline. */
export async function enqueueSale(
  request: CreateOrderRequest,
  giftCardCapCents = 0,
  idempotencyKey: string = crypto.randomUUID()
): Promise<QueuedSale> {
  const refusal = offlineSaleRefusal(request, giftCardCapCents);
  if (refusal) throw new OfflineRefusedError(refusal);
  const id = currentIdentity();
  if (!id) throw new OfflineRefusedError('Sign in before selling offline.');
  const entry: QueuedSale = {
    idempotencyKey,
    orgId: id.orgId,
    userId: id.userId,
    registerId: getSelectedRegisterId() ?? null,
    offlineCreatedAt: Date.now(),
    shownTotalCents: dollarsToCents(request.total),
    request,
  };
  await put(entry);
  notify();
  return entry;
}

export interface PlaceOrderOptions {
  overrideToken?: string;
  /** False for a card sale: its charge already happened, so it is saved or reported, never queued. */
  queueable?: boolean;
  offlineGiftCardCapCents?: number;
}

/**
 * Save the sale, or queue it when there is no connection. A network failure (not an HTTP error) is
 * the only reason to queue; a server refusal reaches the cashier as it always did.
 */
export async function placeOrder(body: CreateOrderRequest, opts: PlaceOrderOptions = {}): Promise<Order | QueuedMarker> {
  // One key for the online attempt and any queued copy: if the server saved the sale but the reply
  // was lost, the queued copy replays to that order instead of ringing the sale a second time.
  const idempotencyKey = crypto.randomUUID();
  const queue = async (): Promise<QueuedMarker> => {
    const entry = await enqueueSale(body, opts.offlineGiftCardCapCents, idempotencyKey);
    return { queued: true, idempotencyKey: entry.idempotencyKey };
  };
  if (opts.queueable && !navigator.onLine) return queue();
  try {
    const order = await ordersApi.create({ ...body, idempotencyKey }, opts.overrideToken);
    reportServerReachable(true);
    return order;
  } catch (error) {
    if (!opts.queueable || !isNetworkError(error)) throw error;
    reportServerReachable(false);
    return queue();
  }
}

function requestFor(entry: QueuedSale): CreateOrderRequest {
  return {
    ...entry.request,
    idempotencyKey: entry.idempotencyKey,
    offlineCreatedAt: entry.offlineCreatedAt,
    shownTotalCents: entry.shownTotalCents,
    orgId: entry.orgId,
  };
}

async function runSync(): Promise<SyncResult> {
  const result: SyncResult = { sent: 0, flagged: 0, stopped: false };
  for (const entry of await listQueue()) {
    try {
      await ordersApi.create(requestFor(entry));
      await remove(entry.idempotencyKey); // 2xx, including the server's replay of a sale it already has
      result.sent += 1;
      reportServerReachable(true);
    } catch (error) {
      if (isNetworkError(error)) reportServerReachable(false);
      const status = error instanceof ApiClientError ? error.status : 0;
      // No answer, a server error or an expired session: nothing is wrong with the sale. Try again later.
      if (status === 0 || status >= 500 || status === 401) {
        result.stopped = true;
        break;
      }
      const code = error instanceof ApiClientError ? (error.body?.code as string | undefined) : undefined;
      await put({ ...entry, rejection: { status, code, message: (error as Error).message, at: Date.now() } });
      // Counted once: a refused sale is retried every pass and must not raise a new alert each time.
      if (!entry.rejection) result.flagged += 1;
    }
  }
  if (!result.stopped) localStorage.setItem(LAST_SYNC_KEY, String(Date.now()));
  notify();
  return result;
}

let inFlight: Promise<SyncResult> | null = null;

/** Send the signed-in org's queued sales, oldest first, one at a time. Concurrent calls share one pass. */
export function syncNow(): Promise<SyncResult> {
  inFlight ??= runSync()
    .catch((error: unknown) => {
      logger.warn('Sale sync failed', error);
      return { sent: 0, flagged: 0, stopped: true };
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

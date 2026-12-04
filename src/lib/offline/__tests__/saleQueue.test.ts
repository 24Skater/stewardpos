import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreateOrderRequest } from '@/lib/api/types';
import { authStore } from '@/lib/auth-store';
import { ApiClientError } from '@/lib/api-client';
import { clearOfflineData } from '../catalogCache';
import { cachedFetch } from '../cachedFetch';
import { clearOnLogout } from '../identity';

const create = vi.fn();
vi.mock('@/lib/api', () => ({ ordersApi: { create: (...a: unknown[]) => create(...a) } }));

import {
  OfflineRefusedError,
  enqueueSale,
  isQueuedMarker,
  lastSyncAt,
  listQueue,
  offlineSaleRefusal,
  placeOrder,
  queueCount,
  syncNow,
} from '../saleQueue';

function signIn(id: string, orgId: string) {
  const body = btoa(JSON.stringify({ id, orgId })).replace(/=+$/, '');
  authStore.setToken(`h.${body}.s`, '1h');
}

function sale(total = 10, extra: Partial<CreateOrderRequest> = {}): CreateOrderRequest {
  return {
    items: [{ productId: 'p1', variantId: 'v1', nameSnapshot: 'Tea', quantity: 2, unitPrice: 5, lineTotal: 10 }],
    subtotal: total,
    total,
    paymentMethod: 'Cash',
    ...extra,
  };
}

const networkDown = () => new TypeError('Failed to fetch');
const refused = (status: number, code: string) => new ApiClientError(status, code, undefined, { code });

/** Empty every org's queue so tests do not leak entries into each other. */
async function wipeQueue() {
  create.mockResolvedValue({ id: 'x' });
  for (const [user, org] of [['u1', 'orgA'], ['u9', 'orgB']]) {
    signIn(user, org);
    await syncNow();
  }
}

beforeEach(async () => {
  create.mockReset();
  localStorage.clear();
  await clearOfflineData();
  await wipeQueue();
  create.mockReset();
  localStorage.clear();
  signIn('u1', 'orgA');
});

describe('offlineSaleRefusal', () => {
  it('allows cash, Zelle and other manual tenders', () => {
    expect(offlineSaleRefusal(sale())).toBeNull();
    expect(offlineSaleRefusal(sale(10, { paymentMethod: 'Zelle' }))).toBeNull();
  });

  it('refuses card, as a method or inside a split', () => {
    expect(offlineSaleRefusal(sale(10, { paymentMethod: 'Card' }))).toMatch(/Card/);
    expect(offlineSaleRefusal(sale(10, { payments: [{ method: 'card', amount: 10 }] }))).toMatch(/Card/);
  });

  it('refuses store credit, membership credit, loyalty and gift card sales', () => {
    expect(offlineSaleRefusal(sale(10, { payments: [{ method: 'store_credit', amount: 5 }] }))).toMatch(/live balance/);
    expect(offlineSaleRefusal(sale(10, { payments: [{ method: 'membership_credit', amount: 5 }] }))).toMatch(/live balance/);
    expect(offlineSaleRefusal(sale(10, { loyalty: { customerId: 'c1' } as never }))).toMatch(/Loyalty/);
    expect(offlineSaleRefusal(sale(10, { giftCards: [{ amountCents: 1000 }] }))).toMatch(/gift cards/);
  });

  it('refuses a gift card by default and caps it when a limit is set', () => {
    const gift = sale(10, { payments: [{ method: 'gift_card', amount: 7.5 }] });
    expect(offlineSaleRefusal(gift)).toMatch(/cannot be used offline/);
    expect(offlineSaleRefusal(gift, 500)).toMatch(/at most \$5\.00/);
    expect(offlineSaleRefusal(gift, 750)).toBeNull();
  });
});

describe('enqueueSale', () => {
  it('stores org, user, key, time and the total the cashier saw', async () => {
    const entry = await enqueueSale(sale(12.34));
    expect(entry).toMatchObject({ orgId: 'orgA', userId: 'u1', shownTotalCents: 1234 });
    expect(entry.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(await queueCount()).toBe(1);
  });

  it('refuses without storing when the tender is not allowed or nobody is signed in', async () => {
    await expect(enqueueSale(sale(10, { paymentMethod: 'Card' }))).rejects.toBeInstanceOf(OfflineRefusedError);
    expect(await queueCount()).toBe(0);
    authStore.clearToken();
    await expect(enqueueSale(sale())).rejects.toThrow(/Sign in/);
  });

  it('keeps the queue when the user logs out, and across a catalog wipe', async () => {
    await enqueueSale(sale());
    await clearOnLogout();
    await clearOfflineData();
    signIn('u1', 'orgA');
    expect(await queueCount()).toBe(1);
  });

  it('only lists the signed-in org entries and leaves others in place', async () => {
    await enqueueSale(sale());
    signIn('u9', 'orgB');
    expect(await queueCount()).toBe(0);
    await enqueueSale(sale());
    signIn('u1', 'orgA');
    expect(await queueCount()).toBe(1);
  });
});

describe('placeOrder', () => {
  it('returns the saved order when the server answers', async () => {
    create.mockResolvedValue({ id: 'o1' });
    expect(await placeOrder(sale(), { queueable: true })).toEqual({ id: 'o1' });
    expect(await queueCount()).toBe(0);
  });

  it('queues on a network error', async () => {
    create.mockRejectedValue(networkDown());
    const result = await placeOrder(sale(), { queueable: true });
    expect(isQueuedMarker(result)).toBe(true);
    expect(await queueCount()).toBe(1);
  });

  it('queues under the key the lost online attempt used, so a sale the server did save replays instead of doubling', async () => {
    create.mockRejectedValue(networkDown());
    const result = await placeOrder(sale(), { queueable: true });
    const sentKey = (create.mock.calls[0][0] as { idempotencyKey?: string }).idempotencyKey;
    expect(sentKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(isQueuedMarker(result) && result.idempotencyKey).toBe(sentKey);
    expect((await listQueue())[0].idempotencyKey).toBe(sentKey);
  });

  it('does not queue an HTTP error', async () => {
    create.mockRejectedValue(new ApiClientError(422, 'Not enough stock'));
    await expect(placeOrder(sale(), { queueable: true })).rejects.toThrow('Not enough stock');
    expect(await queueCount()).toBe(0);
  });

  it('does not queue when the caller says the sale is not queueable', async () => {
    create.mockRejectedValue(networkDown());
    await expect(placeOrder(sale(), { queueable: false })).rejects.toBeInstanceOf(TypeError);
    expect(await queueCount()).toBe(0);
  });

  it('queues without calling the server while the browser is offline', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const result = await placeOrder(sale(), { queueable: true });
    expect(isQueuedMarker(result)).toBe(true);
    expect(create).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('refuses a card sale offline and stores nothing', async () => {
    create.mockRejectedValue(networkDown());
    await expect(placeOrder(sale(10, { paymentMethod: 'Card' }), { queueable: true })).rejects.toBeInstanceOf(OfflineRefusedError);
    expect(await queueCount()).toBe(0);
  });
});

describe('syncNow', () => {
  it('sends oldest first with the key, org and shown total, and removes what was accepted', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(2000);
    const later = await enqueueSale(sale(20));
    vi.setSystemTime(1000);
    const earlier = await enqueueSale(sale(10));
    vi.useRealTimers();
    create.mockResolvedValue({ id: 'o' });

    const result = await syncNow();

    expect(result).toEqual({ sent: 2, flagged: 0, stopped: false });
    expect(create.mock.calls.map((c) => c[0].idempotencyKey)).toEqual([earlier.idempotencyKey, later.idempotencyKey]);
    expect(create.mock.calls[0][0]).toMatchObject({ orgId: 'orgA', shownTotalCents: 1000, offlineCreatedAt: 1000 });
    expect(await queueCount()).toBe(0);
    expect(lastSyncAt()).not.toBeNull();
  });

  it('stops on a network error, keeps everything and does not record a sync', async () => {
    await enqueueSale(sale());
    await enqueueSale(sale());
    create.mockRejectedValue(networkDown());

    expect(await syncNow()).toEqual({ sent: 0, flagged: 0, stopped: true });
    expect(create).toHaveBeenCalledTimes(1);
    expect(await queueCount()).toBe(2);
    expect(lastSyncAt()).toBeNull();
  });

  it('stops on a server error or an expired session without marking the sale', async () => {
    await enqueueSale(sale());
    create.mockRejectedValueOnce(new ApiClientError(503, 'down'));
    expect((await syncNow()).stopped).toBe(true);
    create.mockRejectedValueOnce(new ApiClientError(401, 'expired'));
    expect((await syncNow()).stopped).toBe(true);
    expect((await listQueue())[0].rejection).toBeUndefined();
  });

  it('keeps an org mismatch (409), marks it and carries on with the next sale', async () => {
    await enqueueSale(sale());
    await enqueueSale(sale());
    create.mockRejectedValueOnce(refused(409, 'ORG_MISMATCH')).mockResolvedValueOnce({ id: 'o2' });

    expect(await syncNow()).toEqual({ sent: 1, flagged: 1, stopped: false });

    const left = await listQueue();
    expect(left).toHaveLength(1);
    expect(left[0].rejection).toMatchObject({ status: 409, code: 'ORG_MISMATCH' });
  });

  it.each(['SUBSCRIPTION_READ_ONLY', 'SUBSCRIPTION_REVOKED'])('keeps the queue intact on %s', async (code) => {
    await enqueueSale(sale());
    create.mockRejectedValue(refused(403, code));

    const result = await syncNow();

    expect(result.flagged).toBe(1);
    expect((await listQueue())[0].rejection).toMatchObject({ status: 403, code });
  });

  it('retries a refused sale on the next pass without raising a second alert, and sends it once accepted', async () => {
    await enqueueSale(sale());
    create.mockRejectedValue(refused(403, 'SUBSCRIPTION_READ_ONLY'));
    await syncNow();
    expect((await syncNow()).flagged).toBe(0);

    create.mockReset().mockResolvedValue({ id: 'o' });
    expect((await syncNow()).sent).toBe(1);
    expect(await queueCount()).toBe(0);
  });

  it('treats the server replay response as accepted', async () => {
    await enqueueSale(sale());
    create.mockResolvedValue({ id: 'first-order' });
    expect((await syncNow()).sent).toBe(1);
    expect(await queueCount()).toBe(0);
  });

  it('never sends another org entry', async () => {
    await enqueueSale(sale());
    signIn('u9', 'orgB');
    create.mockResolvedValue({ id: 'o' });

    expect(await syncNow()).toEqual({ sent: 0, flagged: 0, stopped: false });
    expect(create).not.toHaveBeenCalled();
    signIn('u1', 'orgA');
    expect(await queueCount()).toBe(1);
  });

  it('shares one pass between concurrent calls', async () => {
    await enqueueSale(sale());
    create.mockResolvedValue({ id: 'o' });
    const [a, b] = await Promise.all([syncNow(), syncNow()]);
    expect(a).toBe(b);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('reports a stopped pass when the queue itself cannot be read', async () => {
    const open = vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect((await syncNow()).stopped).toBe(true);
    open.mockRestore();
  });
});

describe('product detail cache', () => {
  it('serves the cached detail offline, one record per product', async () => {
    const detail = { id: 'p1', name: 'Tea', modifierGroups: [] } as never;
    await cachedFetch('product', async () => detail, 'product:p1');
    await new Promise((r) => setTimeout(r, 20));

    const offline = await cachedFetch('product', () => Promise.reject(networkDown()), 'product:p1');
    expect(offline).toEqual(detail);
    await expect(cachedFetch('product', () => Promise.reject(networkDown()), 'product:p2')).rejects.toBeInstanceOf(TypeError);
  });
});

describe('database upgrade', () => {
  it('adds the sale queue to a version 1 database and keeps its catalog', async () => {
    await new Promise<void>((resolve, reject) => {
      const del = indexedDB.deleteDatabase('steward-offline');
      del.onsuccess = () => resolve();
      del.onerror = () => reject(del.error);
    });
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open('steward-offline', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('catalog', { keyPath: 'key' }).put({ key: 'k', schema: 1, fetchedAt: 1 });
      req.onsuccess = () => {
        req.result.close();
        resolve();
      };
      req.onerror = () => reject(req.error);
    });

    await enqueueSale(sale());

    expect(await queueCount()).toBe(1);
  });
});

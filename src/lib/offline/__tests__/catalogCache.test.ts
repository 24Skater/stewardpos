import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Product, Settings } from '@/lib/api/types';
import { clearOfflineData, loadCatalog, saveCatalog } from '../catalogCache';
import { cachedFetch } from '../cachedFetch';
import { clearOnLogout, currentIdentity, offlineKey } from '../identity';
import { authStore } from '@/lib/auth-store';

const product = (name: string) => ({ id: name, name, price: 1 }) as unknown as Product;
const settings = (rate: number) => ({ taxRateDefault: rate }) as unknown as Settings;

function tokenFor(id: string, orgId: string): string {
  const body = btoa(JSON.stringify({ id, orgId })).replace(/=+$/, '');
  return `h.${body}.s`;
}

function signIn(id: string, orgId: string) {
  authStore.setToken(tokenFor(id, orgId), '1h');
}

beforeEach(async () => {
  localStorage.clear();
  await clearOfflineData();
});

describe('catalogCache', () => {
  it('replaces a stale version on refresh and stamps fetchedAt', async () => {
    await saveCatalog('o1:u1', { products: [product('old')] });
    const first = await loadCatalog('o1:u1');
    await saveCatalog('o1:u1', { products: [product('new')] });
    const second = await loadCatalog('o1:u1');
    expect(second?.products?.map((p) => p.name)).toEqual(['new']);
    expect(second!.fetchedAt).toBeGreaterThanOrEqual(first!.fetchedAt);
  });

  it('merges parts so saving settings keeps products', async () => {
    await saveCatalog('o1:u1', { products: [product('a')] });
    await saveCatalog('o1:u1', { settings: settings(8) });
    const rec = await loadCatalog('o1:u1');
    expect(rec?.products).toHaveLength(1);
    expect(rec?.settings?.taxRateDefault).toBe(8);
  });

  it('isolates org from org and user from user', async () => {
    await saveCatalog('orgA:u1', { products: [product('a')] });
    expect(await loadCatalog('orgB:u1')).toBeNull();
    expect(await loadCatalog('orgA:u2')).toBeNull();
    expect(await loadCatalog('orgA:u1')).not.toBeNull();
  });

  it('clearOfflineData empties every store', async () => {
    await saveCatalog('o1:u1', { products: [product('a')] });
    await clearOfflineData();
    expect(await loadCatalog('o1:u1')).toBeNull();
  });
});

describe('identity and clearing', () => {
  it('reads org and user from the token, and null for junk', () => {
    expect(currentIdentity()).toBeNull();
    signIn('u1', 'o1');
    expect(currentIdentity()).toEqual({ orgId: 'o1', userId: 'u1' });
    localStorage.setItem('auth_token', 'garbage');
    expect(currentIdentity()).toBeNull();
    authStore.setToken('h.' + btoa(JSON.stringify({ id: 1 })) + '.s', '1h');
    expect(currentIdentity()).toBeNull();
  });

  it('offlineKey returns null when signed out', async () => {
    expect(await offlineKey()).toBeNull();
  });

  it('clears offline data when the signed-in org changes', async () => {
    signIn('u1', 'orgA');
    const keyA = await offlineKey();
    expect(keyA).toBe('orgA:u1');
    await saveCatalog(keyA!, { products: [product('a')] });
    expect(await offlineKey()).toBe('orgA:u1');
    expect(await loadCatalog(keyA!)).not.toBeNull();

    signIn('u1', 'orgB');
    expect(await offlineKey()).toBe('orgB:u1');
    expect(await loadCatalog(keyA!)).toBeNull();
  });

  it('clears offline data on logout', async () => {
    signIn('u1', 'orgA');
    const key = (await offlineKey())!;
    await saveCatalog(key, { products: [product('a')] });
    await clearOnLogout();
    expect(await loadCatalog(key)).toBeNull();
    expect(localStorage.getItem('offline_last_org')).toBeNull();
  });
});

describe('cachedFetch', () => {
  const flush = () => new Promise((r) => setTimeout(r, 20));

  it('stores on success and serves the cache on a network error', async () => {
    signIn('u1', 'orgA');
    const live = await cachedFetch('products', async () => [product('live')]);
    expect(live[0].name).toBe('live');
    await flush();
    const offline = await cachedFetch('products', async () => {
      throw new TypeError('Failed to fetch');
    });
    expect(offline[0].name).toBe('live');
  });

  it('does not serve another user the cache', async () => {
    signIn('u1', 'orgA');
    await cachedFetch('products', async () => [product('live')]);
    await flush();
    signIn('u2', 'orgA');
    await expect(
      cachedFetch('products', async () => {
        throw new TypeError('Failed to fetch');
      }),
    ).rejects.toThrow('Failed to fetch');
  });

  it('rethrows non-network errors without reading the cache', async () => {
    signIn('u1', 'orgA');
    await cachedFetch('products', async () => [product('live')]);
    await flush();
    await expect(
      cachedFetch('products', async () => {
        throw new Error('403');
      }),
    ).rejects.toThrow('403');
  });

  it('treats any failure while navigator is offline as a network error', async () => {
    signIn('u1', 'orgA');
    await cachedFetch('settings', async () => settings(5));
    await flush();
    const spy = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const s = await cachedFetch('settings', async () => {
      throw new Error('boom');
    });
    expect(s.taxRateDefault).toBe(5);
    spy.mockRestore();
  });
});

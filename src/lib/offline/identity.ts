import { authStore } from '@/lib/auth-store';
import { clearOfflineData } from './catalogCache';
import { logger } from '@/lib/logger';

const LAST_ORG_KEY = 'offline_last_org';

interface Identity {
  orgId: string;
  userId: string;
}

/**
 * Who the cache belongs to, read from the session JWT payload.
 *
 * Decoded, not verified: this only picks a cache key. A forged token cannot
 * read anyone's data, it just misses the cache; the server still authorises
 * every real request. Works offline because it needs no round trip.
 */
export function currentIdentity(): Identity | null {
  const token = authStore.getToken();
  if (!token) return null;
  try {
    const b64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const p = JSON.parse(atob(b64)) as { id?: unknown; orgId?: unknown };
    if (typeof p.id !== 'string' || typeof p.orgId !== 'string') return null;
    return { orgId: p.orgId, userId: p.id };
  } catch {
    return null;
  }
}

/**
 * The cache key for the signed-in org and user, or null when there is none.
 * Wipes every offline store first if the org differs from the last one seen.
 */
export async function offlineKey(): Promise<string | null> {
  const id = currentIdentity();
  if (!id) return null;
  const last = localStorage.getItem(LAST_ORG_KEY);
  if (last !== id.orgId) {
    try {
      if (last) await clearOfflineData();
    } catch (error) {
      logger.warn('Could not clear offline data on org change', error);
    }
    localStorage.setItem(LAST_ORG_KEY, id.orgId);
  }
  return `${id.orgId}:${id.userId}`;
}

/** Logout path: forget the org marker and empty every offline store. */
export async function clearOnLogout(): Promise<void> {
  localStorage.removeItem(LAST_ORG_KEY);
  try {
    await clearOfflineData();
  } catch (error) {
    logger.warn('Could not clear offline data on logout', error);
  }
}

import { loadCatalog, saveCatalog, type CatalogData } from './catalogCache';
import { offlineKey } from './identity';
import { logger } from '@/lib/logger';
import { reportServerReachable } from './reachability';

/** A failed fetch() (no connection) rejects with TypeError; an HTTP error is an ApiClientError. */
function isNetworkError(error: unknown): boolean {
  return error instanceof TypeError || (typeof navigator !== 'undefined' && !navigator.onLine);
}

/**
 * Run a catalog fetch; store the result on success, serve the cached copy for the
 * current org and user when the network is down. Other errors propagate unchanged.
 */
export async function cachedFetch<K extends keyof CatalogData>(
  field: K,
  fetcher: () => Promise<NonNullable<CatalogData[K]>>,
): Promise<NonNullable<CatalogData[K]>> {
  try {
    const data = await fetcher();
    reportServerReachable(true);
    void offlineKey()
      .then((key) => key && saveCatalog(key, { [field]: data } as CatalogData))
      .catch((e) => logger.warn('Catalog cache write failed', e));
    return data;
  } catch (error) {
    if (!isNetworkError(error)) {
      reportServerReachable(true); // it answered, even if with an error
      throw error;
    }
    reportServerReachable(false);
    try {
      const key = await offlineKey();
      const cached = key ? (await loadCatalog(key))?.[field] : undefined;
      if (cached) return cached as NonNullable<CatalogData[K]>;
    } catch (e) {
      logger.warn('Catalog cache read failed', e);
    }
    throw error;
  }
}

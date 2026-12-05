import type { Product, Settings } from '@/lib/api/types';

/**
 * Offline catalog store, raw IndexedDB.
 *
 * One database for everything the register keeps offline: the catalog (this file)
 * and the queued sales (saleQueue.ts, its own object store, added in version 2).
 * Catalog records are keyed by `orgId:userId` (see identity.ts) so one org or user never
 * reads another's data on a shared till.
 */
const DB_NAME = 'steward-offline';
const DB_VERSION = 2;
const CATALOG_STORE = 'catalog';
/** Unsynced sales. clearOfflineData never touches it: a logout must not lose a sale. */
export const SALE_QUEUE_STORE = 'saleQueue';
/** Bump when the shape of CatalogData changes; older records then read as absent. */
const CATALOG_SCHEMA = 1;

export interface CatalogData {
  /** Products carry category, variants, price and (when the list includes them) modifier groups. */
  products?: Product[];
  /** Tax rate and the other settings the register prices with. */
  settings?: Settings;
  /** One product's detail, with its option groups; stored under its own key (see cachedFetch scope). */
  product?: Product;
}

export interface CatalogRecord extends CatalogData {
  key: string;
  schema: number;
  fetchedAt: number;
}

function upgrade(db: IDBDatabase, oldVersion: number): void {
  if (oldVersion < 1) db.createObjectStore(CATALOG_STORE, { keyPath: 'key' });
  if (oldVersion < 2) db.createObjectStore(SALE_QUEUE_STORE, { keyPath: 'idempotencyKey' });
}

export function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => upgrade(req.result, e.oldVersion);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Run `run` in one transaction over `storeNames`, resolving with its request result. */
export async function inTx<T>(
  storeNames: string[],
  mode: IDBTransactionMode,
  run: (tx: IDBTransaction) => IDBRequest<T> | void,
): Promise<T | undefined> {
  const db = await openDb();
  return new Promise<T | undefined>((resolve, reject) => {
    const tx = db.transaction(storeNames, mode);
    const req = run(tx);
    tx.oncomplete = () => {
      db.close();
      resolve(req ? req.result : undefined);
    };
    tx.onerror = tx.onabort = () => {
      db.close();
      reject(tx.error);
    };
  });
}

/** Merge `patch` into the record for `key`, replacing any older value and stamping fetchedAt. */
export async function saveCatalog(key: string, patch: CatalogData): Promise<void> {
  await inTx([CATALOG_STORE], 'readwrite', (tx) => {
    const store = tx.objectStore(CATALOG_STORE);
    const get = store.get(key) as IDBRequest<CatalogRecord | undefined>;
    get.onsuccess = () => {
      const prev = get.result?.schema === CATALOG_SCHEMA ? get.result : {};
      store.put({ ...prev, ...patch, key, schema: CATALOG_SCHEMA, fetchedAt: Date.now() });
    };
  });
}

export async function loadCatalog(key: string): Promise<CatalogRecord | null> {
  const rec = await inTx<CatalogRecord | undefined>([CATALOG_STORE], 'readonly', (tx) =>
    tx.objectStore(CATALOG_STORE).get(key),
  );
  return rec && rec.schema === CATALOG_SCHEMA ? rec : null;
}

/** Empty the catalog data. Called on logout and when the signed-in org changes; the sale queue stays. */
export async function clearOfflineData(): Promise<void> {
  const db = await openDb();
  const names = Array.from(db.objectStoreNames).filter((n) => n !== SALE_QUEUE_STORE);
  db.close();
  if (names.length === 0) return;
  await inTx(names, 'readwrite', (tx) => {
    names.forEach((n) => tx.objectStore(n).clear());
  });
}

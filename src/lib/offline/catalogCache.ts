import type { Product, Settings } from '@/lib/api/types';

/**
 * Offline catalog store, raw IndexedDB.
 *
 * One database for everything the register keeps offline. T-42 adds its sale
 * queue as another object store: bump DB_VERSION and add a case to `upgrade`.
 * Records are keyed by `orgId:userId` (see identity.ts) so one org or user never
 * reads another's data on a shared till.
 */
const DB_NAME = 'steward-offline';
const DB_VERSION = 1;
const CATALOG_STORE = 'catalog';
/** Bump when the shape of CatalogData changes; older records then read as absent. */
const CATALOG_SCHEMA = 1;

export interface CatalogData {
  /** Products carry category, variants, price and (when the list includes them) modifier groups. */
  products?: Product[];
  /** Tax rate and the other settings the register prices with. */
  settings?: Settings;
}

export interface CatalogRecord extends CatalogData {
  key: string;
  schema: number;
  fetchedAt: number;
}

function upgrade(db: IDBDatabase, oldVersion: number): void {
  if (oldVersion < 1) db.createObjectStore(CATALOG_STORE, { keyPath: 'key' });
}

function openDb(): Promise<IDBDatabase> {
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
async function inTx<T>(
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

/** Empty every offline store. Called on logout and when the signed-in org changes. */
export async function clearOfflineData(): Promise<void> {
  const db = await openDb();
  const names = Array.from(db.objectStoreNames);
  db.close();
  if (names.length === 0) return;
  await inTx(names, 'readwrite', (tx) => {
    names.forEach((n) => tx.objectStore(n).clear());
  });
}

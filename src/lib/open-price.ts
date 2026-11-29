import type { Product, StoreConfig } from './api';

/** Mirrors the server defaults in `backend/src/services/openPrice.ts`; the server re-checks every amount. */
export const DEFAULT_OPEN_PRICE_MIN_CENTS = 1;
export const DEFAULT_OPEN_PRICE_MAX_CENTS = 100_000;

export interface CentsBounds {
  minCents: number;
  maxCents: number;
}

/** A product's own bounds, else the store's, else the defaults. */
export function openPriceBounds(
  product: Pick<Product, 'openPriceMinCents' | 'openPriceMaxCents'>,
  config?: StoreConfig
): CentsBounds {
  return {
    minCents: product.openPriceMinCents ?? config?.openPriceMinCents ?? DEFAULT_OPEN_PRICE_MIN_CENTS,
    maxCents: product.openPriceMaxCents ?? config?.openPriceMaxCents ?? DEFAULT_OPEN_PRICE_MAX_CENTS,
  };
}

export const formatCents = (cents: number): string => `$${(cents / 100).toFixed(2)}`;

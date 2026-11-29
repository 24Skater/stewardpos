import db from './database';
import type { LastPoVendor } from '../adapters/db/purchaseOrders';

/**
 * Suggested purchase orders: the low-stock list (migration 013 thresholds) grouped by vendor.
 *
 * Rule: a variant at or below its threshold is reordered up to twice that threshold, at least 1 unit.
 * There is no vendor column on products, so a variant's vendor is the one on its most recent
 * non-cancelled purchase order, at that line's cost; a variant never ordered before has no vendor and no
 * cost, and lands in a group with a null vendor for the user to assign.
 */

/** Same fallback the low-stock list uses (products route) when the store sets no `config.lowStockThreshold`. */
const DEFAULT_LOW_STOCK_THRESHOLD = 10;
const REORDER_MULTIPLE = 2;

export interface SuggestedLine {
  productId: string;
  variantId: string;
  productName: string;
  sku: string | null;
  stock: number;
  threshold: number;
  qtyOrdered: number;
  unitCostCents: number | null;
}

export interface SuggestedPurchaseOrder {
  vendorId: string | null;
  vendorName: string | null;
  lines: SuggestedLine[];
}

interface LowStockVariant {
  id: string;
  productId: string;
  productName: string;
  sku?: string | null;
  stock: number;
  threshold: number;
}

export function buildSuggestions(low: LowStockVariant[], lastVendors: LastPoVendor[]): SuggestedPurchaseOrder[] {
  const vendorOf = new Map(lastVendors.map((v) => [v.variantId, v]));
  const groups = new Map<string, SuggestedPurchaseOrder>();
  for (const v of low) {
    const vendor = vendorOf.get(v.id);
    const key = vendor?.vendorId ?? '';
    const group = groups.get(key) ?? { vendorId: vendor?.vendorId ?? null, vendorName: vendor?.vendorName ?? null, lines: [] };
    group.lines.push({
      productId: v.productId,
      variantId: v.id,
      productName: v.productName,
      sku: v.sku ?? null,
      stock: v.stock,
      threshold: v.threshold,
      qtyOrdered: Math.max(1, REORDER_MULTIPLE * v.threshold - v.stock),
      unitCostCents: vendor?.unitCostCents ?? null,
    });
    groups.set(key, group);
  }
  return [...groups.values()];
}

export async function suggestPurchaseOrders(): Promise<SuggestedPurchaseOrder[]> {
  const adapter = db.getAdapter();
  const settings = (await adapter.getSettings()) as Record<string, unknown> | null;
  const configured = ((settings?.config ?? {}) as Record<string, unknown>).lowStockThreshold;
  const fallback =
    typeof configured === 'number' && Number.isFinite(configured) && configured >= 0 ? configured : DEFAULT_LOW_STOCK_THRESHOLD;
  const low = (await adapter.getLowStockVariants(fallback)) as unknown as LowStockVariant[];
  return buildSuggestions(low, await adapter.getLastPoVendors(low.map((v) => v.id)));
}

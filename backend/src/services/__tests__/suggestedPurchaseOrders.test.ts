import { describe, it, expect, vi, beforeEach } from 'vitest';

const getSettings = vi.fn();
const getLowStockVariants = vi.fn();
const getLastPoVendors = vi.fn();

vi.mock('../database', () => ({ default: { getAdapter: () => ({ getSettings, getLowStockVariants, getLastPoVendors }) } }));

const { buildSuggestions, suggestPurchaseOrders } = await import('../suggestedPurchaseOrders');

const low = (id: string, stock: number, threshold: number) => ({
  id, productId: `p-${id}`, productName: `Product ${id}`, sku: `SKU-${id}`, stock, threshold,
});

beforeEach(() => {
  vi.resetAllMocks();
});

describe('buildSuggestions', () => {
  it('orders up to twice the threshold, at least one, grouped by last vendor', () => {
    const groups = buildSuggestions(
      [low('a', 2, 10), low('b', 0, 5), low('c', 10, 5), low('d', 3, 4)],
      [
        { variantId: 'a', vendorId: 'v1', vendorName: 'Acme', unitCostCents: 250 },
        { variantId: 'b', vendorId: 'v1', vendorName: 'Acme', unitCostCents: 100 },
        { variantId: 'c', vendorId: 'v2', vendorName: 'Zed', unitCostCents: 0 },
      ]
    );
    expect(groups.map((g) => [g.vendorId, g.lines.map((l) => [l.variantId, l.qtyOrdered, l.unitCostCents])])).toEqual([
      ['v1', [['a', 18, 250], ['b', 10, 100]]],
      ['v2', [['c', 1, 0]]],
      [null, [['d', 5, null]]],
    ]);
    expect(groups[2].vendorName).toBeNull();
  });

  it('returns nothing when nothing is low', () => {
    expect(buildSuggestions([], [])).toEqual([]);
  });
});

describe('suggestPurchaseOrders', () => {
  it.each([
    [{ config: { lowStockThreshold: 3 } }, 3],
    [{ config: { lowStockThreshold: 0 } }, 0],
    [{ config: { lowStockThreshold: -1 } }, 10],
    [null, 10],
  ])('uses the store threshold %j as %i', async (settings, expected) => {
    getSettings.mockResolvedValue(settings);
    getLowStockVariants.mockResolvedValue([low('a', 0, expected)]);
    getLastPoVendors.mockResolvedValue([]);
    const out = await suggestPurchaseOrders();
    expect(getLowStockVariants).toHaveBeenCalledWith(expected);
    expect(getLastPoVendors).toHaveBeenCalledWith(['a']);
    expect(out[0].lines[0].qtyOrdered).toBe(Math.max(1, expected * 2));
  });
});

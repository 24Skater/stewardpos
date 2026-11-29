import { describe, it, expect, vi, beforeEach } from 'vitest';

const getMarginRows = vi.fn();
vi.mock('../database', () => ({ default: { getAdapter: () => ({ getMarginRows }) } }));

const { getMarginByProduct } = await import('../reports');
const RANGE = { from: 0, to: 1 };

const row = (over: Record<string, unknown>) => ({
  productId: 'p', name: 'Beans', quantity: 4, revenueCents: 2000, costedQuantity: 4, costedRevenueCents: 2000, costCents: 1200, ...over,
});

beforeEach(() => {
  vi.resetAllMocks();
});

describe('getMarginByProduct', () => {
  it('computes margin and percent in cents', async () => {
    getMarginRows.mockResolvedValue([row({})]);
    const out = await getMarginByProduct(RANGE);
    expect(out.products[0]).toMatchObject({ revenue: 20, cost: 12, margin: 8, marginPercent: 40, hasCost: true });
    expect(out.totals).toMatchObject({ costedRevenue: 20, cost: 12, margin: 8, marginPercent: 40, productsWithoutCost: 0 });
  });

  it('reports no cost as unknown, not 100 percent, and leaves it out of the totals', async () => {
    getMarginRows.mockResolvedValue([
      row({}),
      row({ productId: 'q', name: 'Mystery', revenueCents: 9999, costedQuantity: 0, costedRevenueCents: 0, costCents: 0 }),
    ]);
    const out = await getMarginByProduct(RANGE);
    expect(out.products[1]).toMatchObject({ revenue: 99.99, hasCost: false, cost: null, margin: null, marginPercent: null, costedRevenue: null });
    expect(out.totals).toMatchObject({ costedRevenue: 20, margin: 8, productsWithoutCost: 1 });
  });

  it('counts only the costed share of a partly costed product, and treats a zero cost as a cost', async () => {
    getMarginRows.mockResolvedValue([row({ revenueCents: 3000, costedRevenueCents: 1000, costedQuantity: 2, costCents: 0 })]);
    const out = await getMarginByProduct(RANGE);
    expect(out.products[0]).toMatchObject({ revenue: 30, costedRevenue: 10, margin: 10, marginPercent: 100 });
  });

  it('has null percent when there are no sales', async () => {
    getMarginRows.mockResolvedValue([]);
    expect((await getMarginByProduct(RANGE)).totals).toMatchObject({ margin: 0, marginPercent: null, productsWithoutCost: 0 });
  });
});

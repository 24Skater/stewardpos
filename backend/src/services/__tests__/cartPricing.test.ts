import { describe, it, expect, vi, beforeEach } from 'vitest';

const getProductById = vi.fn();
const getSettings = vi.fn();
const listTaxClasses = vi.fn();
const listTaxRates = vi.fn();

vi.mock('../database', () => ({
  default: { getAdapter: () => ({ getProductById, getSettings, listTaxClasses, listTaxRates }) },
}));

const { priceCart } = await import('../cartPricing');

const actor = { mayGrantManualDiscount: false };
const TEA = { id: 'p-tea', name: 'Tea', basePrice: 7, variants: [] };

beforeEach(() => {
  getProductById.mockReset();
  getSettings.mockReset();
  listTaxClasses.mockReset();
  listTaxRates.mockReset();
  getProductById.mockResolvedValue(TEA);
  listTaxClasses.mockResolvedValue([]);
  listTaxRates.mockResolvedValue([]);
});

describe('priceCart tax', () => {
  // Same figures as pricing.test.ts: 7.00 at 8% is 0.56 tax.
  it('prices a store that never configured tax classes exactly as before', async () => {
    getSettings.mockResolvedValue({ taxRateDefault: 0.08 });
    const priced = await priceCart([{ productId: 'p-tea', quantity: 1 }], [], actor);
    expect(priced).toMatchObject({ subtotal: 7, taxTotal: 0.56, total: 7.56 });
    expect(priced.taxLines).toEqual([{ rateId: null, name: 'Tax', rateBps: 800, taxableCents: 700, taxCents: 56 }]);
  });

  it('prices a migrated store (Standard class holding the old rate) identically', async () => {
    getSettings.mockResolvedValue({ taxRateDefault: 0.08, taxMode: 'exclusive', taxRounding: 'order', taxDefaultTaxable: true });
    listTaxRates.mockResolvedValue([{ id: 'r1', jurisdictionId: 'j', name: 'Default', rateBps: 800, active: true }]);
    listTaxClasses.mockResolvedValue([{ id: 'c1', name: 'Standard', kind: 'rates', rateIds: ['r1'] }]);
    const priced = await priceCart([{ productId: 'p-tea', quantity: 1 }], [], actor);
    expect(priced).toMatchObject({ subtotal: 7, taxTotal: 0.56, total: 7.56 });
    expect(priced.taxLines[0]).toMatchObject({ rateId: 'r1', taxCents: 56 });
  });

  it('charges no tax when nothing is configured and the legacy rate is 0', async () => {
    getSettings.mockResolvedValue(null);
    const priced = await priceCart([{ productId: 'p-tea', quantity: 1 }], [], actor);
    expect(priced).toMatchObject({ taxTotal: 0, total: 7, taxLines: [] });
  });

  it('honours a product tax class', async () => {
    getSettings.mockResolvedValue({ taxRateDefault: 0.08 });
    getProductById.mockResolvedValue({ ...TEA, taxClassId: 'c-free' });
    listTaxClasses.mockResolvedValue([{ id: 'c-free', name: 'Food', kind: 'exempt', rateIds: [] }]);
    const priced = await priceCart([{ productId: 'p-tea', quantity: 1 }], [], actor);
    expect(priced).toMatchObject({ taxTotal: 0, total: 7 });
  });
});

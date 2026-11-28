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

describe('priceCart tip', () => {
  const cart = [{ productId: 'p-tea', quantity: 1 }];
  const withTips = { taxRateDefault: 0.08, features: { tips: true } };

  it('adds a preset tip on the pre-tax amount and never taxes it', async () => {
    getSettings.mockResolvedValue(withTips);
    const priced = await priceCart(cart, [], actor, { tip: { presetBps: 2000 } });
    expect(priced).toMatchObject({ subtotal: 7, taxTotal: 0.56, tip: 1.4, total: 8.96 });
  });

  it('adds a custom amount in cents', async () => {
    getSettings.mockResolvedValue(withTips);
    const priced = await priceCart(cart, [], actor, { tip: { amountCents: 333 } });
    expect(priced).toMatchObject({ taxTotal: 0.56, tip: 3.33, total: 10.89 });
  });

  it('bases a preset on the inclusive pre-tax amount', async () => {
    getSettings.mockResolvedValue({ ...withTips, taxMode: 'inclusive' });
    const plain = await priceCart(cart, [], actor);
    const priced = await priceCart(cart, [], actor, { tip: { presetBps: 2000 } });
    const base = Math.round(plain.total * 100) - Math.round(plain.taxTotal * 100);
    expect(priced.tip).toBe(Math.floor((base * 2000 + 5000) / 10000) / 100);
    expect(priced.taxTotal).toBe(plain.taxTotal);
  });

  it('rejects a tip when the feature is off and reports 0 otherwise', async () => {
    getSettings.mockResolvedValue({ taxRateDefault: 0.08 });
    await expect(priceCart(cart, [], actor, { tip: { amountCents: 100 } })).rejects.toThrow('Tips are not enabled');
    expect((await priceCart(cart, [], actor)).tip).toBe(0);
  });
});

describe('priceCart tax exemption', () => {
  it('charges no tax when the switch is on and the sale is exempt', async () => {
    getSettings.mockResolvedValue({ taxRateDefault: 0.08, features: { taxExemption: true } });
    const priced = await priceCart([{ productId: 'p-tea', quantity: 1 }], [], actor, { taxExempt: true });
    expect(priced).toMatchObject({ subtotal: 7, taxTotal: 0, total: 7, taxLines: [] });
  });

  it('refuses an exempt sale when the switch is off', async () => {
    getSettings.mockResolvedValue({ taxRateDefault: 0.08 });
    await expect(
      priceCart([{ productId: 'p-tea', quantity: 1 }], [], actor, { taxExempt: true })
    ).rejects.toThrow('Tax exemption is not enabled');
  });
});

import { describe, it, expect } from 'vitest';
import { allocateCents, computeTax, type TaxContext } from '../taxEngine';
import { repriceOrder, type PriceableProduct } from '../pricing';

const STATE = { id: 'r-state', jurisdictionId: 'j', name: 'State', rateBps: 600, active: true };
const CITY = { id: 'r-city', jurisdictionId: 'j', name: 'City', rateBps: 250, active: true };
const OFF = { id: 'r-off', jurisdictionId: 'j', name: 'Retired', rateBps: 900, active: false };

const ctx = (over: Partial<TaxContext> = {}): TaxContext => ({
  mode: 'exclusive',
  rounding: 'order',
  defaultTaxable: true,
  classes: [
    { id: 'c-std', name: 'Standard', kind: 'rates', rateIds: [STATE.id] },
    { id: 'c-both', name: 'Both', kind: 'rates', rateIds: [STATE.id, CITY.id, OFF.id] },
    { id: 'c-free', name: 'Food', kind: 'exempt', rateIds: [] },
    { id: 'c-tax', name: 'Taxable', kind: 'taxable', rateIds: [] },
  ],
  rates: [STATE, CITY, OFF],
  legacyRateBps: 0,
  ...over,
});

describe('allocateCents', () => {
  it('splits proportionally and always sums to the total', () => {
    expect(allocateCents(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocateCents(5, [10, 20])).toEqual([2, 3]);
    expect(allocateCents(7, [0, 0])).toEqual([0, 0]);
    expect(allocateCents(0, [5])).toEqual([0]);
  });
});

describe('computeTax', () => {
  it('taxes a line at the Standard class by default', () => {
    const r = computeTax([{ lineId: 'a', netCents: 1000 }], ctx());
    expect(r.totalTaxCents).toBe(60);
    expect(r.lines[0]).toEqual({ lineId: 'a', taxCents: 60, rates: [{ rateId: 'r-state', cents: 60 }] });
    expect(r.byRate).toEqual([{ rateId: 'r-state', name: 'State', rateBps: 600, taxableCents: 1000, taxCents: 60 }]);
  });

  it('applies two rates to one line and ignores inactive rates', () => {
    const r = computeTax([{ lineId: 'a', netCents: 1000, taxClassId: 'c-both' }], ctx());
    expect(r.lines[0].rates).toEqual([
      { rateId: 'r-state', cents: 60 },
      { rateId: 'r-city', cents: 25 },
    ]);
    expect(r.totalTaxCents).toBe(85);
  });

  it('produces 0 for exempt classes and non-taxable lines', () => {
    const r = computeTax(
      [
        { lineId: 'food', netCents: 500, taxClassId: 'c-free' },
        { lineId: 'tip', netCents: 200, nonTaxable: true },
        { lineId: 'zero', netCents: 0 },
      ],
      ctx()
    );
    expect(r.totalTaxCents).toBe(0);
    expect(r.byRate).toEqual([]);
  });

  it('uses tax_default_taxable for a product with no class, and the default rates for kind taxable', () => {
    const lines = [{ lineId: 'a', netCents: 1000 }];
    expect(computeTax(lines, ctx({ defaultTaxable: false })).totalTaxCents).toBe(0);
    expect(computeTax([{ lineId: 'a', netCents: 1000, taxClassId: 'c-tax' }], ctx({ defaultTaxable: false })).totalTaxCents).toBe(60);
    expect(computeTax([{ lineId: 'a', netCents: 1000, taxClassId: 'gone' }], ctx()).totalTaxCents).toBe(60);
  });

  it('falls back to the legacy settings rate when no Standard class exists', () => {
    const r = computeTax([{ lineId: 'a', netCents: 700 }], ctx({ classes: [], rates: [], legacyRateBps: 800 }));
    expect(r.totalTaxCents).toBe(56);
    expect(r.byRate[0]).toMatchObject({ rateId: null, rateBps: 800, taxableCents: 700, taxCents: 56 });
    expect(computeTax([{ lineId: 'a', netCents: 700 }], ctx({ classes: [], rates: [] })).totalTaxCents).toBe(0);
  });

  it('rounds half-up once per order, or per line', () => {
    // 3 lines of 25c at 6%: 1.5c each. Per line rounds 2+2+2 = 6; per order 75c * 6% = 4.5 -> 5.
    const lines = [0, 1, 2].map((i) => ({ lineId: String(i), netCents: 25 }));
    const byOrder = computeTax(lines, ctx({ rounding: 'order' }));
    const byLine = computeTax(lines, ctx({ rounding: 'line' }));
    expect(byOrder.totalTaxCents).toBe(5);
    expect(byOrder.lines.map((l) => l.taxCents)).toEqual([2, 2, 1]);
    expect(byLine.totalTaxCents).toBe(6);
    expect(byLine.lines.map((l) => l.taxCents)).toEqual([2, 2, 2]);
  });

  it('backs tax out of an inclusive price', () => {
    const one = computeTax([{ lineId: 'a', netCents: 1060 }], ctx({ mode: 'inclusive' }));
    expect(one.totalTaxCents).toBe(60);
    expect(one.byRate[0].taxableCents).toBe(1000);
    // Two rates: 1085 gross at 6% + 2.5% -> 60 + 25.
    const two = computeTax([{ lineId: 'a', netCents: 1085, taxClassId: 'c-both' }], ctx({ mode: 'inclusive' }));
    expect(two.lines[0].rates.map((x) => x.cents)).toEqual([60, 25]);
  });
});

describe('repriceOrder with configured tax', () => {
  const tea: PriceableProduct = { id: 'p-tea', name: 'Tea', basePrice: 10 };
  const bread: PriceableProduct = { id: 'p-bread', name: 'Bread', basePrice: 10, taxClassId: 'c-free' };
  const catalog = new Map([
    ['p-tea', tea],
    ['p-bread', bread],
  ]);
  const lines = [
    { productId: 'p-tea', quantity: 1 },
    { productId: 'p-bread', quantity: 1 },
  ];

  it('discounts before tax and leaves exempt lines untaxed', () => {
    // $20 less $4 discount is spread evenly: tea nets $8 -> 6% = $0.48.
    const priced = repriceOrder(lines, catalog, { taxRate: 0, tax: ctx(), requestedDiscount: 4 });
    expect(priced.taxTotal).toBe(0.48);
    expect(priced.total).toBe(16.48);
    expect(priced.taxLines).toEqual([{ rateId: 'r-state', name: 'State', rateBps: 600, taxableCents: 800, taxCents: 48 }]);
  });

  it('does not add tax on top in inclusive mode', () => {
    const priced = repriceOrder([{ productId: 'p-tea', quantity: 1 }], catalog, {
      taxRate: 0,
      tax: ctx({ mode: 'inclusive' }),
    });
    expect(priced.total).toBe(10);
    expect(priced.taxTotal).toBe(0.57);
  });
});

describe('computeTax exempt sale', () => {
  it('yields 0 for every line when the context is exempt', () => {
    const r = computeTax([{ lineId: 'a', netCents: 1000 }], ctx({ exempt: true }));
    expect(r.totalTaxCents).toBe(0);
    expect(r.byRate).toEqual([]);
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';

const getProductById = vi.fn();
const getServiceById = vi.fn();
const getSettings = vi.fn();
const listTaxClasses = vi.fn();
const listTaxRates = vi.fn();

vi.mock('../database', () => ({
  default: { getAdapter: () => ({ getProductById, getServiceById, getSettings, listTaxClasses, listTaxRates }) },
}));

const { priceCart } = await import('../cartPricing');
const { priceDocument } = await import('../documentPricing');

const actor = { mayGrantManualDiscount: false };

// A latte in a size (variant, +1.50) with an optional shot (modifier, +0.75).
const LATTE = {
  id: 'p-latte',
  name: 'Latte',
  basePrice: 3.33,
  variants: [{ id: 'v-large', size: 'Large', priceDelta: 1.5, stock: 50 }],
  modifierGroups: [
    {
      groupId: 'g1',
      name: 'Extras',
      isRequired: false,
      minSelections: 0,
      maxSelections: null,
      options: [{ id: 'o-shot', name: 'Shot', priceDelta: 0.75, soldOut: false }],
    },
  ],
};
const SERVICE = { id: 's-tune', name: 'Tune-up', basePrice: 33.33, unitType: 'hourly', isActive: true };
// What the register would hold if a service were a catalog product: same price, default tax class.
const SERVICE_AS_PRODUCT = { id: 'p-svc', name: 'Tune-up', basePrice: 33.33, variants: [] };

const PRODUCT_LINE = { productId: 'p-latte', variantId: 'v-large', modifierOptionIds: ['o-shot'], quantity: 3 };

beforeEach(() => {
  for (const fn of [getProductById, getServiceById, getSettings, listTaxClasses, listTaxRates]) fn.mockReset();
  getProductById.mockImplementation(async (id: string) =>
    id === 'p-latte' ? LATTE : id === 'p-svc' ? SERVICE_AS_PRODUCT : null
  );
  getServiceById.mockResolvedValue(SERVICE);
  // Two rates in the Standard class, so grouping and rounding across lines is exercised.
  listTaxRates.mockResolvedValue([
    { id: 'r1', jurisdictionId: 'j', name: 'State', rateBps: 825, active: true },
    { id: 'r2', jurisdictionId: 'j', name: 'City', rateBps: 125, active: true },
  ]);
  listTaxClasses.mockResolvedValue([{ id: 'c1', name: 'Standard', kind: 'rates', rateIds: ['r1', 'r2'] }]);
});

describe.each([
  ['exclusive', 'order'],
  ['exclusive', 'line'],
  ['inclusive', 'order'],
  ['inclusive', 'line'],
] as const)('a document priced like the register (%s, %s rounding)', (taxMode, taxRounding) => {
  it('matches the same lines rung through priceCart', async () => {
    getSettings.mockResolvedValue({ taxRateDefault: 0.08, taxMode, taxRounding, taxDefaultTaxable: true });

    const doc = await priceDocument([PRODUCT_LINE, { serviceId: 's-tune', quantity: 3 }]);
    const register = await priceCart([PRODUCT_LINE, { productId: 'p-svc', quantity: 3 }], [], actor);

    expect(doc.subtotal).toBe(register.subtotal);
    expect(doc.taxTotal).toBe(register.taxTotal);
    expect(doc.total).toBe(register.total);
    expect(doc.taxLines).toEqual(register.taxLines);
    expect(doc.taxTotal).toBeGreaterThan(0);
  });
});

describe('priceDocument', () => {
  beforeEach(() => {
    getSettings.mockResolvedValue({ taxRateDefault: 0.08, taxMode: 'exclusive', taxRounding: 'order' });
  });

  it('includes the variant and modifier in the unit price and keeps request order', async () => {
    const doc = await priceDocument([{ serviceId: 's-tune', quantity: 1 }, PRODUCT_LINE]);

    expect(doc.lines).toEqual([
      { serviceId: 's-tune', description: 'Tune-up', quantity: 1, unitPrice: 33.33, lineTotal: 33.33 },
      expect.objectContaining({
        productId: 'p-latte',
        variantId: 'v-large',
        modifierOptionIds: ['o-shot'],
        description: 'Latte',
        unitPrice: 5.58,
        lineTotal: 16.74,
      }),
    ]);
    expect(doc.subtotal).toBe(50.07);
  });

  it('prices a service-only document', async () => {
    const doc = await priceDocument([{ serviceId: 's-tune', quantity: 1 }]);

    expect(doc.subtotal).toBe(33.33);
    expect(doc.total).toBe(doc.subtotal + doc.taxTotal);
    expect(doc.taxTotal).toBeGreaterThan(0);
  });

  it('rounds a fractional quantity of a service to the cent', async () => {
    const doc = await priceDocument([{ serviceId: 's-tune', quantity: 1.5 }]);

    expect(doc.lines[0]).toMatchObject({ unitPrice: 33.33, lineTotal: 50 });
  });

  it('never lets an extra property reach pricing, such as a client open price', async () => {
    const line = { ...PRODUCT_LINE, openPriceCents: 1, unitPrice: 0.01, lineTotal: 0.01 };

    const doc = await priceDocument([line]);

    expect(doc.lines[0].unitPrice).toBe(5.58);
    expect(doc.openPriceLines).toEqual([]);
  });

  it('refuses an empty document', async () => {
    await expect(priceDocument([])).rejects.toThrow('at least one line');
  });

  it.each([0, -1, NaN, Infinity])('refuses a service quantity of %s', async (quantity) => {
    await expect(priceDocument([{ serviceId: 's-tune', quantity }])).rejects.toThrow('greater than 0');
  });

  it('refuses an unknown service', async () => {
    getServiceById.mockResolvedValue(null);

    await expect(priceDocument([{ serviceId: 'nope', quantity: 1 }])).rejects.toThrow('no longer available');
  });

  it('refuses an inactive service', async () => {
    getServiceById.mockResolvedValue({ ...SERVICE, isActive: false });

    await expect(priceDocument([{ serviceId: 's-tune', quantity: 1 }])).rejects.toThrow('no longer available');
  });

  it('refuses a service with no price', async () => {
    getServiceById.mockResolvedValue({ ...SERVICE, basePrice: null });

    await expect(priceDocument([{ serviceId: 's-tune', quantity: 1 }])).rejects.toThrow('has no price');
  });

  it('refuses an unknown product, as the register does', async () => {
    await expect(priceDocument([{ productId: 'nope', quantity: 1 }])).rejects.toThrow('no longer available');
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ValidationError } from '../../utils/errors';

const getProductById = vi.fn();
const getSettings = vi.fn();
const listTaxClasses = vi.fn();
const listTaxRates = vi.fn();

vi.mock('../database', () => ({
  default: { getAdapter: () => ({ getProductById, getSettings, listTaxClasses, listTaxRates }) },
}));

const { priceCart } = await import('../cartPricing');
const { resolveModifiers } = await import('../pricing');

const actor = { mayGrantManualDiscount: false };

const opt = (id: string, priceDelta: number, soldOut = false) => ({
  id,
  groupId: 'g',
  name: `Option ${id}`,
  priceDelta,
  sortOrder: 0,
  isDefault: false,
  soldOut,
});
const group = (groupId: string, min: number, max: number | null, isRequired: boolean, options: ReturnType<typeof opt>[]) => ({
  groupId,
  name: `Group ${groupId}`,
  sortOrder: 0,
  minSelections: min,
  maxSelections: max,
  isRequired,
  options,
});

const SIZE = group('size', 1, 1, true, [opt('small', 0), opt('large', 1.5)]);
const EXTRAS = group('extras', 0, 2, false, [opt('shot', 0.75), opt('syrup', 0.5), opt('foam', 0.25), opt('gone', 1, true)]);
const COFFEE = { id: 'p-coffee', name: 'Coffee', basePrice: 4, variants: [], modifierGroups: [SIZE, EXTRAS] };

const line = (modifierOptionIds?: string[]) => [{ productId: 'p-coffee', quantity: 2, modifierOptionIds }];

beforeEach(() => {
  [getProductById, getSettings, listTaxClasses, listTaxRates].forEach((m) => {
    m.mockReset();
  });
  getProductById.mockResolvedValue(COFFEE);
  getSettings.mockResolvedValue({ taxRateDefault: 0.1 });
  listTaxClasses.mockResolvedValue([]);
  listTaxRates.mockResolvedValue([]);
});

describe('priceCart modifiers', () => {
  it('adds each chosen delta to the unit price and snapshots the options', async () => {
    const priced = await priceCart(line(['large', 'shot']), [], actor);
    // 4.00 + 1.50 + 0.75 = 6.25 each, two of them.
    expect(priced.items[0]).toMatchObject({ unitPrice: 6.25, lineTotal: 12.5 });
    expect(priced.items[0].modifiers).toEqual([
      { optionId: 'large', name: 'Option large', priceDelta: 1.5 },
      { optionId: 'shot', name: 'Option shot', priceDelta: 0.75 },
    ]);
    expect(priced.subtotal).toBe(12.5);
  });

  it('taxes the delta along with the base price', async () => {
    const priced = await priceCart(line(['large']), [], actor);
    // (4.00 + 1.50) * 2 = 11.00 at 10% is 1.10.
    expect(priced).toMatchObject({ subtotal: 11, taxTotal: 1.1, total: 12.1 });
    expect(priced.taxLines[0]).toMatchObject({ taxableCents: 1100, taxCents: 110 });
  });

  it('takes a percentage discount off the delta too', async () => {
    const priced = await priceCart(line(['large']), [{ source: 'manual', type: 'percentage', value: 10, reason: 'x' }], {
      mayGrantManualDiscount: true,
    });
    expect(priced.discountTotal).toBe(1.1);
  });

  it('ignores a price the client sends with the line', async () => {
    const cheat = [{ productId: 'p-coffee', quantity: 1, modifierOptionIds: ['small'], unitPrice: 0.01, priceDelta: -3 }];
    const priced = await priceCart(cheat as never, [], actor);
    expect(priced.subtotal).toBe(4);
  });

  it('is unchanged for a product with no modifier groups', async () => {
    getProductById.mockResolvedValue({ ...COFFEE, modifierGroups: undefined });
    const priced = await priceCart(line(), [], actor);
    expect(priced.items[0].modifiers).toEqual([]);
    expect(priced.subtotal).toBe(8);
  });

  it('rejects a missing required group', async () => {
    await expect(priceCart(line(), [], actor)).rejects.toThrow(/at least 1 for "Group size"/);
    await expect(priceCart(line(['shot']), [], actor)).rejects.toBeInstanceOf(ValidationError);
  });

  it('treats a required group with minimum 0 as needing one choice', async () => {
    getProductById.mockResolvedValue({ ...COFFEE, modifierGroups: [group('size', 0, 1, true, [opt('small', 0)])] });
    await expect(priceCart(line(), [], actor)).rejects.toThrow(/at least 1/);
  });

  it('rejects more than the maximum', async () => {
    await expect(priceCart(line(['small', 'shot', 'syrup', 'foam']), [], actor)).rejects.toThrow(/at most 2 for "Group extras"/);
    await expect(priceCart(line(['small', 'large']), [], actor)).rejects.toThrow(/at most 1/);
  });

  it('allows any number when the maximum is unlimited', async () => {
    getProductById.mockResolvedValue({
      ...COFFEE,
      modifierGroups: [group('x', 0, null, false, [opt('a', 0), opt('b', 0), opt('c', 0)])],
    });
    await expect(priceCart(line(['a', 'b', 'c']), [], actor)).resolves.toBeDefined();
  });

  it('rejects a sold-out option', async () => {
    await expect(priceCart(line(['small', 'gone']), [], actor)).rejects.toThrow('"Option gone" is sold out');
  });

  it('rejects a sold-out product', async () => {
    getProductById.mockResolvedValue({ ...COFFEE, soldOut: true });
    await expect(priceCart(line(['small']), [], actor)).rejects.toThrow('"Coffee" is sold out');
  });

  it('rejects an option from a group that is not bound to the product', async () => {
    await expect(priceCart(line(['small', 'from-another-group']), [], actor)).rejects.toThrow(/not available for "Coffee"/);
  });

  it('rejects the same option twice', async () => {
    await expect(priceCart(line(['small', 'shot', 'shot']), [], actor)).rejects.toThrow('Each option can be chosen once');
  });

  it('rejects a delta that takes the price below zero', async () => {
    getProductById.mockResolvedValue({ ...COFFEE, modifierGroups: [group('x', 0, 1, false, [opt('neg', -5)])] });
    await expect(priceCart(line(['neg']), [], actor)).rejects.toThrow(/less than nothing/);
  });

  it('allows a negative delta that keeps the price positive', async () => {
    getProductById.mockResolvedValue({ ...COFFEE, modifierGroups: [group('x', 0, 1, false, [opt('neg', -1)])] });
    expect((await priceCart(line(['neg']), [], actor)).subtotal).toBe(6);
  });
});

describe('resolveModifiers', () => {
  it('returns nothing for a product without groups', () => {
    expect(resolveModifiers({ id: 'p', name: 'P', basePrice: 1 })).toEqual([]);
  });
});

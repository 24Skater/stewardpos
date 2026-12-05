import { describe, it, expect } from 'vitest';
import {
  calculateChange,
  repriceOrder,
  toCents,
  toDollars,
  variantPriceCents,
  type PriceableProduct,
} from '../pricing';
import { GIFT_CARD_LINE_ID } from '../../adapters/db/giftCardLedger';
import { DONATION_LINE_ID } from '../../adapters/db/donations';

const TEA: PriceableProduct = {
  id: 'p-tea',
  name: 'Loose Leaf Tea',
  basePrice: 3.5,
  variants: [
    { id: 'v-small', priceDelta: 0, stock: 10, enabled: true },
    { id: 'v-large', size: 'Large', color: 'Green', priceDelta: 1.25, stock: 4, enabled: true },
    { id: 'v-tin', priceOverride: 12, priceDelta: 99, stock: 2, enabled: true },
    { id: 'v-retired', priceDelta: 0, stock: 50, enabled: false },
  ],
};

const catalog = new Map<string, PriceableProduct>([[TEA.id, TEA]]);
const noTax = { taxRate: 0 };

describe('cents conversion', () => {
  it('round-trips a dollar amount', () => {
    expect(toDollars(toCents(19.99))).toBe(19.99);
  });

  it('rounds rather than truncating', () => {
    expect(toCents(2.999)).toBe(300);
    expect(toCents(2.994)).toBe(299);
  });

  it('is exact for the two-decimal prices a catalog actually holds', () => {
    for (const dollars of [0.01, 0.99, 1, 3.5, 19.99, 1234.56]) {
      expect(toDollars(toCents(dollars))).toBe(dollars);
    }
  });
});

describe('variantPriceCents', () => {
  it('uses the base price when there is no variant', () => {
    expect(variantPriceCents(TEA)).toBe(350);
  });

  it('adds the delta', () => {
    expect(variantPriceCents(TEA, TEA.variants![1])).toBe(475);
  });

  it('lets an override replace the base price and ignore the delta', () => {
    expect(variantPriceCents(TEA, TEA.variants![2])).toBe(1200);
  });
});

describe('repriceOrder', () => {
  it('ignores the price the caller asked for', () => {
    // The whole point: a request claiming a penny gets the catalog's price.
    const priced = repriceOrder(
      [{ productId: 'p-tea', variantId: 'v-small', quantity: 1 }],
      catalog,
      noTax
    );

    expect(priced.items[0].unitPrice).toBe(3.5);
    expect(priced.total).toBe(3.5);
  });

  it('snapshots the name from the catalog, not the request', () => {
    const priced = repriceOrder([{ productId: 'p-tea', quantity: 1 }], catalog, noTax);

    expect(priced.items[0].nameSnapshot).toBe('Loose Leaf Tea');
  });

  it('carries the variant size and colour onto the line for the receipt', () => {
    const priced = repriceOrder(
      [{ productId: 'p-tea', variantId: 'v-large', quantity: 1 }],
      catalog,
      noTax
    );

    expect(priced.items[0].size).toBe('Large');
    expect(priced.items[0].color).toBe('Green');
  });

  it('multiplies by quantity', () => {
    const priced = repriceOrder(
      [{ productId: 'p-tea', variantId: 'v-large', quantity: 3 }],
      catalog,
      noTax
    );

    expect(priced.items[0].lineTotal).toBe(14.25);
    expect(priced.subtotal).toBe(14.25);
  });

  it('applies tax to the discounted subtotal', () => {
    const priced = repriceOrder([{ productId: 'p-tea', quantity: 2 }], catalog, {
      taxRate: 0.08,
      requestedDiscount: 1,
    });

    // 7.00 - 1.00 = 6.00 taxable, 8% = 0.48
    expect(priced.subtotal).toBe(7);
    expect(priced.discountTotal).toBe(1);
    expect(priced.taxTotal).toBe(0.48);
    expect(priced.total).toBe(6.48);
  });

  it('stays exact where floating-point dollars would drift', () => {
    // 3 x $0.10 at 10% is a case where naive float arithmetic lands on
    // 0.30000000000000004 and a cent goes missing in the rounding.
    const dime: PriceableProduct = { id: 'p-dime', name: 'Dime', basePrice: 0.1 };
    const priced = repriceOrder([{ productId: 'p-dime', quantity: 3 }], new Map([['p-dime', dime]]), {
      taxRate: 0.1,
    });

    expect(priced.subtotal).toBe(0.3);
    expect(priced.taxTotal).toBe(0.03);
    expect(priced.total).toBe(0.33);
  });

  it('never lets a discount take the total below zero', () => {
    const priced = repriceOrder([{ productId: 'p-tea', quantity: 1 }], catalog, {
      taxRate: 0,
      requestedDiscount: 1000,
    });

    expect(priced.discountTotal).toBe(3.5);
    expect(priced.total).toBe(0);
  });

  it('rejects an unknown product', () => {
    expect(() => repriceOrder([{ productId: 'nope', quantity: 1 }], catalog, noTax)).toThrow(
      /no longer available/
    );
  });

  it('rejects an unknown variant', () => {
    expect(() =>
      repriceOrder([{ productId: 'p-tea', variantId: 'nope', quantity: 1 }], catalog, noTax)
    ).toThrow(/no longer available/);
  });

  it('rejects a disabled variant', () => {
    expect(() =>
      repriceOrder([{ productId: 'p-tea', variantId: 'v-retired', quantity: 1 }], catalog, noTax)
    ).toThrow(/not for sale/);
  });

  it('refuses to oversell', () => {
    expect(() =>
      repriceOrder([{ productId: 'p-tea', variantId: 'v-tin', quantity: 3 }], catalog, noTax)
    ).toThrow(/Only 2 .* left in stock/);
  });

  it('sums duplicate lines for the same variant before checking stock', () => {
    // Two lines of 2 against a stock of 2: each passes alone, the pair must not.
    expect(() =>
      repriceOrder(
        [
          { productId: 'p-tea', variantId: 'v-tin', quantity: 2 },
          { productId: 'p-tea', variantId: 'v-tin', quantity: 2 },
        ],
        catalog,
        noTax
      )
    ).toThrow(/left in stock/);
  });

  it('rejects a fractional quantity', () => {
    expect(() =>
      repriceOrder([{ productId: 'p-tea', quantity: 1.5 }], catalog, noTax)
    ).toThrow(/whole number/);
  });

  it('rejects an empty order', () => {
    expect(() => repriceOrder([], catalog, noTax)).toThrow(/at least one item/);
  });
});

describe('calculateChange', () => {
  it('gives back the difference', () => {
    expect(calculateChange(17.42, 20)).toBe(2.58);
  });

  it('gives nothing back on exact payment', () => {
    expect(calculateChange(19.99, 19.99)).toBe(0);
  });

  it('is exact where floating-point dollars are not', () => {
    // 20 - 19.99 lands on 0.010000000000001563 in float dollars, which is not
    // a coin anyone can hand over.
    expect(calculateChange(19.99, 20)).toBe(0.01);
    expect(calculateChange(0.3, 100)).toBe(99.7);
  });

  it('refuses a short tender rather than treating it as zero change', () => {
    // Rounding a shortfall away would record the difference as revenue that
    // never arrived.
    expect(() => calculateChange(20, 19.99)).toThrow(/\$0\.01 short/);
  });

  it('names the shortfall so the cashier can ask for it', () => {
    expect(() => calculateChange(50, 20)).toThrow(/\$30\.00 short/);
  });

  it('handles a large note against a small sale', () => {
    expect(calculateChange(1.25, 100)).toBe(98.75);
  });
});

describe('repriceOrder unit price override', () => {
  it('uses the resolved unit price instead of the catalog price', () => {
    const priced = repriceOrder([{ productId: 'p-tea', quantity: 3, unitPriceCents: 125 }], catalog, noTax);
    expect(priced.items[0].unitPrice).toBe(1.25);
    expect(priced.subtotal).toBe(3.75);
  });
});

describe('gift cards sold in a sale', () => {
  const tax = { taxRate: 0.1, requestedDiscount: 0 };
  const tea = (quantity = 1) => [{ productId: 'p-tea', variantId: 'v-small', quantity }];

  it('is not taxed and not discounted, and is reported apart from the catalog subtotal', () => {
    const priced = repriceOrder(tea(2), catalog, { ...tax, giftCardCents: [2500], requestedDiscount: 7 });
    // Tea: 2 x $3.50 = $7.00, discounted to nothing; the $25 card is untouched and untaxed.
    expect(priced.subtotal).toBe(32);
    expect(priced.discountTotal).toBe(7);
    expect(priced.taxTotal).toBe(0);
    expect(priced.total).toBe(25);
    expect(priced.giftCardSoldCents).toBe(2500);
    const card = priced.items[1];
    expect(card).toMatchObject({ productId: GIFT_CARD_LINE_ID, quantity: 1, lineDiscount: 0, taxCents: 0, lineTotal: 25 });
  });

  it('clamps a discount to the catalog subtotal, never reaching into the card', () => {
    const priced = repriceOrder(tea(1), catalog, { ...tax, giftCardCents: [1000], requestedDiscount: 999 });
    expect(priced.discountTotal).toBe(3.5);
    expect(priced.total).toBe(10);
  });

  it('taxes only the catalog lines', () => {
    const priced = repriceOrder(tea(2), catalog, { ...tax, giftCardCents: [10000] });
    expect(priced.taxTotal).toBe(0.7);
    expect(priced.total).toBe(107.7);
  });

  it('prices a cart of nothing but gift cards, and refuses an empty one', () => {
    const priced = repriceOrder([], catalog, { ...tax, giftCardCents: [500, 700] });
    expect(priced.items).toHaveLength(2);
    expect(priced.total).toBe(12);
    expect(priced.giftCardSoldCents).toBe(1200);
    expect(() => repriceOrder([], catalog, tax)).toThrow(/at least one item/);
  });

  it.each([0, -5, 1.5])('refuses an amount of %s cents', (cents) => {
    expect(() => repriceOrder([], catalog, { ...tax, giftCardCents: [cents] })).toThrow(/whole number of cents/);
  });
});

describe('a donation in a sale', () => {
  const tax = { taxRate: 0.1, requestedDiscount: 0 };
  const tea = (quantity = 1) => [{ productId: 'p-tea', variantId: 'v-small', quantity }];
  const donation = { cents: 500, label: 'Donation' };

  it('adds no tax, takes no discount and is reported apart from the items', () => {
    const priced = repriceOrder(tea(2), catalog, { ...tax, donation, requestedDiscount: 7 });
    // Tea 2 x $3.50 = $7.00, discounted to nothing; the $5 donation is untouched and untaxed.
    expect(priced.subtotal).toBe(12);
    expect(priced.discountTotal).toBe(7);
    expect(priced.taxTotal).toBe(0);
    expect(priced.total).toBe(5);
    expect(priced.donationCents).toBe(500);
    expect(priced.giftCardSoldCents).toBe(0);
    expect(priced.items[1]).toMatchObject({
      productId: DONATION_LINE_ID, variantId: DONATION_LINE_ID, kind: 'donation', nameSnapshot: 'Donation',
      quantity: 1, lineDiscount: 0, taxCents: 0, taxDetail: [], modifiers: [], lineTotal: 5,
    });
    expect(priced.items[0].kind).toBe('item');
  });

  it('leaves the tax on the items exactly as without a donation', () => {
    const without = repriceOrder(tea(2), catalog, tax);
    const withGift = repriceOrder(tea(2), catalog, { ...tax, donation });
    expect(withGift.taxTotal).toBe(without.taxTotal);
    expect(withGift.total).toBe(without.total + 5);
    expect(withGift.taxLines).toEqual(without.taxLines);
  });

  it('stays untaxed beside a gift card, each reported on its own', () => {
    const priced = repriceOrder(tea(1), catalog, { ...tax, giftCardCents: [1000], donation });
    expect(priced.giftCardSoldCents).toBe(1000);
    expect(priced.donationCents).toBe(500);
    expect(priced.taxTotal).toBe(0.35);
    expect(priced.items.map((i) => i.productId)).toEqual(['p-tea', GIFT_CARD_LINE_ID, DONATION_LINE_ID]);
  });

  it('is not taxed in an inclusive store either', () => {
    const inclusive = {
      mode: 'inclusive' as const, rounding: 'order' as const, defaultTaxable: true, classes: [], rates: [], legacyRateBps: 0,
    };
    const priced = repriceOrder(tea(1), catalog, { ...tax, tax: inclusive, donation });
    expect(priced.total).toBe(3.5 + 5);
    expect(priced.items[1].taxCents).toBe(0);
  });

  it('can stand alone: subtotal is the donation, no tax, a discount has nothing to apply to', () => {
    const priced = repriceOrder([], catalog, { ...tax, donation, requestedDiscount: 3 });
    expect(priced).toMatchObject({ subtotal: 5, discountTotal: 0, taxTotal: 0, total: 5, donationCents: 500 });
    expect(priced.items).toHaveLength(1);
    expect(priced.items[0].kind).toBe('donation');
  });

  it('still refuses a sale with neither an item nor a donation', () => {
    expect(() => repriceOrder([], catalog, tax)).toThrow(/at least one item/);
  });

  it('reports no donation when none was given', () => {
    expect(repriceOrder(tea(1), catalog, tax).donationCents).toBe(0);
  });
});

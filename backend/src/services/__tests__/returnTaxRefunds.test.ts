import { describe, it, expect } from 'vitest';
import { repriceReturn, type OriginalOrder } from '../returnPricing';

const rate = (cents: number, taxable: number) => [
  { rateId: 'r1', name: 'State', rateBps: 700, cents, taxableCents: taxable },
];

// Three lines, tax 1.00 + 0.01 + 0.34 = 1.35 at the sale, tip 1.00 on a 30.00 subtotal.
const TAXED: OriginalOrder = {
  id: 'o2',
  subtotal: 30,
  taxTotal: 1.35,
  tip: 1,
  total: 32.35,
  items: [
    { id: 'a', productId: 'pa', nameSnapshot: 'A', quantity: 3, unitPrice: 3, lineTotal: 9, taxCents: 100, taxDetail: rate(100, 900) },
    { id: 'b', productId: 'pb', nameSnapshot: 'B', quantity: 1, unitPrice: 1, lineTotal: 1, taxCents: 1, taxDetail: rate(1, 100) },
    { id: 'c', productId: 'pc', nameSnapshot: 'C', quantity: 1, unitPrice: 20, lineTotal: 20, taxCents: 34, taxDetail: rate(34, 2000) },
  ],
};

const cents = (n: number) => Math.round(n * 100);

describe('repriceReturn with stored line tax and tip', () => {
  it('refunds one of three lines from that line stored tax', () => {
    const priced = repriceReturn(TAXED, [{ originalOrderItemId: 'c', returnQuantity: 1 }]);

    expect(priced.taxTotal).toBe(0.34);
    expect(priced.tip).toBe(0.67); // 1.00 x 20 / 30
    expect(priced.total).toBe(21.01);
    expect(priced.taxLines).toEqual([
      { rateId: 'r1', name: 'State', rateBps: 700, taxableCents: -2000, taxCents: -34 },
    ]);
  });

  it('three partial returns sum exactly to the original tax and tip', () => {
    const first = repriceReturn(TAXED, [{ originalOrderItemId: 'a', returnQuantity: 1 }]);
    const second = repriceReturn(TAXED, [{ originalOrderItemId: 'a', returnQuantity: 1 }], [
      { status: 'completed', items: [{ originalOrderItemId: 'a', returnQuantity: 1 }] },
    ]);
    const third = repriceReturn(
      TAXED,
      [
        { originalOrderItemId: 'a', returnQuantity: 1 },
        { originalOrderItemId: 'b', returnQuantity: 1 },
        { originalOrderItemId: 'c', returnQuantity: 1 },
      ],
      [
        { status: 'completed', items: [{ originalOrderItemId: 'a', returnQuantity: 1 }] },
        { status: 'approved', items: [{ originalOrderItemId: 'a', returnQuantity: 1 }] },
      ]
    );
    const all = [first, second, third];

    expect(all.reduce((n, p) => n + cents(p.taxTotal), 0)).toBe(135);
    expect(all.reduce((n, p) => n + cents(p.tip), 0)).toBe(100);
    expect(all.reduce((n, p) => n + cents(p.subtotal), 0)).toBe(3000);
    expect(all.reduce((n, p) => n + p.taxLines[0].taxCents, 0)).toBe(-135);
  });

  it('a rejected return does not consume tax or tip', () => {
    const priced = repriceReturn(TAXED, [{ originalOrderItemId: 'c', returnQuantity: 1 }], [
      { status: 'rejected', items: [{ originalOrderItemId: 'c', returnQuantity: 1 }] },
    ]);
    expect(priced.taxTotal).toBe(0.34);
  });

  it('reads stored cents only, so a rate changed after the sale cannot move the refund', () => {
    // Nothing in the order or the call carries today's rate.
    const priced = repriceReturn(TAXED, [{ originalOrderItemId: 'a', returnQuantity: 3 }]);
    expect(priced.taxTotal).toBe(1);
    expect(priced.taxLines[0].taxCents).toBe(-100);
  });

  it('reports but does not add tax already inside an inclusive price', () => {
    const inclusive: OriginalOrder = { ...TAXED, total: 31 };
    const priced = repriceReturn(inclusive, [{ originalOrderItemId: 'c', returnQuantity: 1 }]);
    expect(priced.taxTotal).toBe(0.34);
    expect(priced.total).toBe(20.67);
  });

  it('keeps the legacy apportioning when lines carry no stored tax', () => {
    const legacy: OriginalOrder = {
      id: 'o1',
      subtotal: 30,
      taxTotal: 3,
      total: 33,
      items: [
        { id: 'x', productId: 'px', nameSnapshot: 'X', quantity: 3, unitPrice: 5, lineTotal: 15, taxCents: null },
        { id: 'y', productId: 'py', nameSnapshot: 'Y', quantity: 1, unitPrice: 15, lineTotal: 15 },
      ],
    };
    const priced = repriceReturn(legacy, [{ originalOrderItemId: 'x', returnQuantity: 3 }]);
    expect(priced.taxTotal).toBe(1.5);
    expect(priced.taxLines).toEqual([]);
    expect(priced.tip).toBe(0);
  });
});

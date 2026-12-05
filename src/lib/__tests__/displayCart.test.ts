import { describe, expect, it } from 'vitest';
import type { CartItem } from '../api/types';
import { displayCartOf } from '../displayCart';

const line: CartItem = { productId: 'p1', variantId: 'v1', quantity: 2, price: 9.99, notes: 'hot', openPriceCents: 500, modifierOptionIds: ['o1'] };
const base = { cart: [line], appliedDiscounts: [], taxExemption: null, tip: null, giftSales: [], loyalty: null, paying: false };

describe('displayCartOf', () => {
  it('sends what is being sold and never a price', () => {
    const body = displayCartOf(base);

    expect(body.items).toEqual([{ productId: 'p1', variantId: 'v1', quantity: 2, notes: 'hot', openPriceCents: 500, modifierOptionIds: ['o1'] }]);
    expect(JSON.stringify(body)).not.toContain('9.99');
    expect(body.paymentStatus).toBe('cart');
  });

  it('omits empty optional parts and marks a charge in progress', () => {
    const body = displayCartOf({ ...base, cart: [{ productId: 'p2', variantId: '', quantity: 1, price: 1 }], paying: true });

    expect(body.items).toEqual([{ productId: 'p2', quantity: 1 }]);
    expect(body).not.toHaveProperty('tip');
    expect(body).not.toHaveProperty('giftCards');
    expect(body.paymentStatus).toBe('paying');
  });

  it('carries the tip, exemption, gift cards and loyalty the register has', () => {
    const body = displayCartOf({
      ...base,
      tip: { presetBps: 1500 },
      taxExemption: { certificateNumber: 'C1' },
      giftSales: [2500],
      loyalty: { customerId: 'c1', redeemPoints: 10 },
    });

    expect(displayCartOf({ ...base, customerId: 'c1' }).customerId).toBe('c1');
    expect(displayCartOf(base)).not.toHaveProperty('customerId');
    expect(body).toMatchObject({ tip: { presetBps: 1500 }, taxExemption: { certificateNumber: 'C1' }, giftCards: [{ amountCents: 2500 }], loyalty: { customerId: 'c1', redeemPoints: 10 } });
  });
});

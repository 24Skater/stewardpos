import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import Cart from '../Cart';
import Receipt from '../Receipt';
import { lineKeyOf } from '@/lib/register-math';
import type { CartItem, Order, OrderItem, Product, Settings } from '@/lib/api';

/** Modifier options and notes show on the cart line and the receipt; lines are keyed by them. */

const PRODUCT = {
  id: 'p1',
  name: 'Latte',
  category: 'Drinks',
  basePrice: 4,
  variants: [{ id: 'v1', stock: 9, enabled: true }],
  createdAt: 0,
  updatedAt: 0,
} as Product;

const LINE: CartItem = {
  productId: 'p1',
  variantId: 'v1',
  quantity: 1,
  price: 4.5,
  nameSnapshot: 'Latte',
  modifierOptionIds: ['o-oat'],
  modifiers: [{ optionId: 'o-oat', name: 'Oat', priceDelta: 0.5 }],
  notes: 'extra hot',
};

describe('Cart lines with modifiers', () => {
  it('shows the options and the note under the item', () => {
    render(<Cart items={[{ ...LINE, product: PRODUCT }]} onUpdateQuantity={vi.fn()} onRemoveItem={vi.fn()} onCheckout={vi.fn()} />);

    expect(screen.getByText('Oat (+$0.50)')).toBeInTheDocument();
    expect(screen.getByText('Note: extra hot')).toBeInTheDocument();
  });

  it('addresses a line by its key', () => {
    const onRemoveItem = vi.fn();
    const onUpdateQuantity = vi.fn();
    render(<Cart items={[{ ...LINE, product: PRODUCT }]} onUpdateQuantity={onUpdateQuantity} onRemoveItem={onRemoveItem} onCheckout={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Remove Latte from the order' }));
    fireEvent.click(screen.getByRole('button', { name: 'Increase quantity of Latte' }));

    expect(onRemoveItem).toHaveBeenCalledWith(lineKeyOf(LINE));
    expect(onUpdateQuantity).toHaveBeenCalledWith(lineKeyOf(LINE), 1);
  });
});

describe('lineKeyOf', () => {
  const base = { productId: 'p1', variantId: 'v1' };

  it('separates lines that differ by options or note', () => {
    const keys = new Set([
      lineKeyOf(base),
      lineKeyOf({ ...base, modifierOptionIds: ['a'] }),
      lineKeyOf({ ...base, modifierOptionIds: ['a', 'b'] }),
      lineKeyOf({ ...base, notes: 'hot' }),
      lineKeyOf({ ...base, openPriceCents: 500 }),
      lineKeyOf({ ...base, openPriceCents: 600 }),
    ]);
    expect(keys.size).toBe(6);
  });

  it('ignores option order and treats no options like an empty list', () => {
    expect(lineKeyOf({ ...base, modifierOptionIds: ['b', 'a'] })).toBe(lineKeyOf({ ...base, modifierOptionIds: ['a', 'b'] }));
    expect(lineKeyOf(base)).toBe(lineKeyOf({ ...base, modifierOptionIds: [] }));
  });
});

describe('Receipt lines with modifiers', () => {
  it('prints the option lines and the note', () => {
    const items = [
      {
        id: 'oi1',
        productId: 'p1',
        nameSnapshot: 'Latte',
        quantity: 1,
        unitPrice: 4.5,
        lineDiscount: 0,
        lineTotal: 4.5,
        notes: 'extra hot',
        modifiers: [{ optionId: 'o-oat', name: 'Oat', priceDelta: 0.5 }],
      } as OrderItem,
    ];
    const order = { id: 'o1', createdAt: 0, subtotal: 4.5, discountTotal: 0, taxTotal: 0, total: 4.5, paymentMethod: 'cash' } as Order;

    render(<Receipt order={order} orderItems={items} settings={{ storeName: 'Cafe' } as Settings} />);

    expect(screen.getByText(/\+ Oat/)).toBeInTheDocument();
    expect(screen.getByText('Note: extra hot')).toBeInTheDocument();
  });
});

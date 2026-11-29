import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import QuickKeyGrid from '../QuickKeyGrid';
import type { Product, QuickKey } from '@/lib/api';

const onSelect = vi.fn();

beforeEach(() => {
  onSelect.mockReset();
});

const product = (id: string, name: string, extra: Partial<Product> = {}): Product => ({
  id,
  name,
  category: 'Misc',
  basePrice: 2.5,
  variants: [],
  createdAt: 0,
  updatedAt: 0,
  ...extra,
});
const key = (productId: string, position: number): QuickKey => ({ id: `k${position}`, registerId: null, productId, position });

const PRODUCTS = [product('a', 'Apple'), product('b', 'Book'), product('item', 'Item', { openPrice: true, basePrice: 0 })];

function labels(): string[] {
  return screen.getAllByRole('button').map((button) => button.querySelector('span')?.textContent ?? '');
}

describe('QuickKeyGrid', () => {
  it('shows tiles in saved order, not catalog order', () => {
    render(<QuickKeyGrid keys={[key('b', 1), key('a', 0), key('item', 2)]} products={PRODUCTS} openPriceAllowed onSelect={onSelect} />);
    expect(labels()).toEqual(['Apple', 'Book', 'Item']);
    expect(screen.getByText('Enter price')).toBeInTheDocument();
    expect(screen.getAllByText('$2.50')).toHaveLength(2);
  });

  it('hides open-price tiles on a register that may not ring them', () => {
    render(<QuickKeyGrid keys={[key('a', 0), key('item', 1)]} products={PRODUCTS} openPriceAllowed={false} onSelect={onSelect} />);
    expect(labels()).toEqual(['Apple']);
  });

  it('skips a key whose product is gone, and says so when nothing is left', () => {
    const { rerender } = render(<QuickKeyGrid keys={[key('gone', 0), key('a', 1)]} products={PRODUCTS} openPriceAllowed onSelect={onSelect} />);
    expect(labels()).toEqual(['Apple']);
    rerender(<QuickKeyGrid keys={[key('gone', 0)]} products={PRODUCTS} openPriceAllowed onSelect={onSelect} />);
    expect(screen.getByText(/No quick keys yet/)).toBeInTheDocument();
  });

  it('selects the tapped product', () => {
    render(<QuickKeyGrid keys={[key('a', 0)]} products={PRODUCTS} openPriceAllowed onSelect={onSelect} />);
    fireEvent.click(screen.getByRole('button', { name: /Apple/ }));
    expect(onSelect).toHaveBeenCalledWith(PRODUCTS[0]);
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';

/** A quote becomes a register cart whose prices come from the server's cart quote, not the quote. */

const quotesApi = { get: vi.fn() };
const productsApi = { get: vi.fn() };
const ordersApi = { quote: vi.fn() };
vi.mock('@/lib/api', () => ({ quotesApi, productsApi, ordersApi }));

const { cartFromQuote } = await import('../quoteCart');

beforeEach(() => {
  [quotesApi, productsApi, ordersApi].forEach((api) => Object.values(api).forEach((fn) => fn.mockReset()));
});

describe('cartFromQuote', () => {
  it('carries lines over and takes the price from the server quote', async () => {
    quotesApi.get.mockResolvedValue({
      items: [
        { productId: 'p1', variantId: 'v1', quantity: 2, unitPrice: 999, description: 'Mug', notes: 'gift', modifierOptionIds: ['m1'] },
        { productId: 'p2', quantity: 1, unitPrice: 999, description: 'Cap' },
      ],
    });
    productsApi.get.mockResolvedValue({ variants: [{ id: 'off', enabled: false }, { id: 'v2', enabled: true }] });
    ordersApi.quote.mockResolvedValue({ items: [{ unitPrice: 12, nameSnapshot: 'Mug' }, { unitPrice: 20, nameSnapshot: 'Cap' }] });

    const cart = await cartFromQuote('q1');

    expect(ordersApi.quote).toHaveBeenCalledWith({
      items: [
        { productId: 'p1', variantId: 'v1', quantity: 2, notes: 'gift', modifierOptionIds: ['m1'] },
        { productId: 'p2', variantId: 'v2', quantity: 1 },
      ],
    });
    expect(cart).toEqual([
      { productId: 'p1', variantId: 'v1', quantity: 2, price: 12, nameSnapshot: 'Mug', notes: 'gift', modifierOptionIds: ['m1'] },
      { productId: 'p2', variantId: 'v2', quantity: 1, price: 20, nameSnapshot: 'Cap' },
    ]);
  });

  it('refuses a quote with a service line', async () => {
    quotesApi.get.mockResolvedValue({ items: [{ serviceId: 's1', quantity: 1, description: 'Setup' }] });

    await expect(cartFromQuote('q1')).rejects.toThrow('convert it to an invoice');
  });

  it('refuses an empty quote and a product with no variant', async () => {
    quotesApi.get.mockResolvedValueOnce({ items: [] });
    await expect(cartFromQuote('q1')).rejects.toThrow('no items');

    quotesApi.get.mockResolvedValueOnce({ items: [{ productId: 'p1', quantity: 1, description: 'Mug' }] });
    productsApi.get.mockResolvedValue({ variants: [] });
    await expect(cartFromQuote('q1')).rejects.toThrow('no variant');
  });
});

import { ordersApi, productsApi, quotesApi } from '@/lib/api';
import type { CartItem } from '@/lib/api';

/**
 * A quote's lines as a register cart. Only the product, variant, quantity, notes and options are
 * carried over; the displayed price comes from the server's cart quote, never from the quote's own
 * prices, and checkout reprices again. A service line cannot be sold on an order.
 */
export async function cartFromQuote(quoteId: string): Promise<CartItem[]> {
  const quote = await quotesApi.get(quoteId);
  if (quote.items.length === 0) throw new Error('This quote has no items');
  if (quote.items.some((i) => !i.productId)) {
    throw new Error('This quote has service lines; convert it to an invoice instead');
  }

  const lines = await Promise.all(
    quote.items.map(async (item) => {
      const productId = item.productId as string;
      let variantId = item.variantId;
      if (!variantId) {
        const product = await productsApi.get(productId);
        variantId = (product.variants.find((v) => v.enabled) ?? product.variants[0])?.id;
        if (!variantId) throw new Error(`${item.description} has no variant to sell`);
      }
      return { productId, variantId, quantity: item.quantity, notes: item.notes, modifierOptionIds: item.modifierOptionIds };
    })
  );

  const priced = await ordersApi.quote({
    items: lines.map((l) => ({
      productId: l.productId,
      variantId: l.variantId,
      quantity: l.quantity,
      ...(l.notes ? { notes: l.notes } : {}),
      ...(l.modifierOptionIds?.length ? { modifierOptionIds: l.modifierOptionIds } : {}),
    })),
  });

  return lines.map((l, i) => ({
    productId: l.productId,
    variantId: l.variantId,
    quantity: l.quantity,
    price: priced.items[i]?.unitPrice ?? 0,
    nameSnapshot: priced.items[i]?.nameSnapshot ?? quote.items[i].description,
    ...(l.notes ? { notes: l.notes } : {}),
    ...(l.modifierOptionIds?.length ? { modifierOptionIds: l.modifierOptionIds } : {}),
  }));
}

import type { CartItem } from './api/types';
import type { DisplayCartRequest } from './api/display';
import type { TipRequest } from './tips';

interface DisplayCartInput {
  cart: CartItem[];
  appliedDiscounts: object[];
  taxExemption: { certificateNumber: string; reason?: string } | null;
  tip: TipRequest | null;
  giftSales: number[];
  /** The donation on the sale, in cents. */
  donation?: number | null;
  loyalty: { customerId: string; redeemPoints?: number } | null;
  customerId?: string | null;
  /** A card is being charged right now. */
  paying: boolean;
}

/**
 * The cart as the customer display endpoint wants it: what is being sold, never what it costs. The
 * server prices it the same way it prices a quote.
 */
export function displayCartOf(input: DisplayCartInput): DisplayCartRequest {
  return {
    items: input.cart.map((item) => ({
      productId: item.productId,
      ...(item.variantId ? { variantId: item.variantId } : {}),
      quantity: item.quantity,
      ...(item.notes ? { notes: item.notes } : {}),
      ...(item.openPriceCents !== undefined ? { openPriceCents: item.openPriceCents } : {}),
      ...(item.modifierOptionIds?.length ? { modifierOptionIds: item.modifierOptionIds } : {}),
    })),
    appliedDiscounts: input.appliedDiscounts,
    ...(input.taxExemption ? { taxExemption: input.taxExemption } : {}),
    ...(input.tip ? { tip: input.tip } : {}),
    ...(input.giftSales.length ? { giftCards: input.giftSales.map((amountCents) => ({ amountCents })) } : {}),
    ...(input.donation ? { donation: { amountCents: input.donation } } : {}),
    ...(input.loyalty ? { loyalty: input.loyalty } : {}),
    ...(input.customerId ? { customerId: input.customerId } : {}),
    paymentStatus: input.paying ? 'paying' : 'cart',
  };
}

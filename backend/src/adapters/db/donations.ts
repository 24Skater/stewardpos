/**
 * Stands in for product_id and variant_id on the order line of a donation (T-69), as GIFT_CARD_LINE_ID
 * does for a gift card: those columns are NOT NULL and have no foreign key. Adapters skip stock for it,
 * item and margin reports skip it, and the journal books it to its own source.
 */
export const DONATION_LINE_ID = '00000000-0000-0000-0000-0000000000d1';

/** The `kind` a line carries in the API and the order.created webhook. */
export function lineKind(productId: unknown): 'donation' | 'item' {
  return productId === DONATION_LINE_ID ? 'donation' : 'item';
}

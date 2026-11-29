// Every event type we emit. Receivers subscribe by these names, so adding one
// here is a public API change.
export const EVENT_CATALOG = {
  'order.created': 'A sale was completed.',
  'order.refunded': 'A return or refund was recorded against an order.',
  'customer.created': 'A customer record was created.',
  'gift_card.issued': 'A gift card was issued (the code is never included).',
  'gift_card.redeemed': 'Part or all of a gift card balance was spent.',
  'gift_card.voided': 'A gift card was voided and its remaining balance written off.',
  'loyalty.earned': 'Loyalty points were earned on a sale.',
  'loyalty.redeemed': 'Loyalty points were redeemed against a sale.',
  'invoice.created': 'An invoice was created.',
  'invoice.paid': 'An invoice was paid in full.',
  'invoice.voided': 'An invoice was voided.',
  'quote.accepted': 'A quote was accepted and converted to an invoice.',
  'timeclock.clocked_in': 'A staff member or volunteer clocked in.',
  'timeclock.clocked_out': 'A staff member or volunteer clocked out, or a forgotten punch was closed by the system.',
  'purchase_order.sent': 'A purchase order was sent to its vendor.',
  'purchase_order.received': 'A purchase order was received in full.',
} as const;

export type EventType = keyof typeof EVENT_CATALOG;

interface OutboxAdapter {
  enqueueOutboxEvent(type: string, data: unknown): Promise<void>;
}

/**
 * Write an event and fan it out to matching active subscriptions. Delivery
 * happens later in the job runner, never on the caller's request path.
 *
 * order.created and order.refunded are written inside the order/return
 * transaction by the adapters themselves; this standalone form is for changes
 * that have no transaction of their own.
 */
export async function enqueueEvent(adapter: OutboxAdapter, type: EventType, data: unknown): Promise<void> {
  if (!(type in EVENT_CATALOG)) throw new Error(`Unknown event type: ${type}`);
  await adapter.enqueueOutboxEvent(type, data);
}

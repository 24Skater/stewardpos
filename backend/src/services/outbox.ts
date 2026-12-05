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
  'order.status_changed': 'A pickup order moved to a new fulfillment status.',
  'subscription.renewed': 'A membership period was billed: a renewal invoice was created.',
  'subscription.past_due': 'A membership went past due: its renewal invoice stayed unpaid after the last reminder.',
  'subscription.cancelled': 'A membership was cancelled.',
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

/** One line of a new order as a kitchen display or online store needs it. Amounts are dollars, like every other order event. */
export interface OrderCreatedLine {
  /** 'donation' for a donation line, which a receiver may ignore or route; else 'item'. */
  kind: 'donation' | 'item';
  name: string;
  quantity: number;
  modifiers: { name: string }[];
  note: string | null;
  lineTotal: number;
}

/**
 * The fields added to `order.created` for kitchen displays and online stores.
 * Cost, margin, staff and card data are never copied in here; the order fields
 * that were already published stay alongside, so old receivers keep working.
 */
export interface OrderCreatedData {
  orderId: string;
  /** "pos" for a sale rung up at a register, else the sender's externalSource. */
  source: string;
  externalSource: string | null;
  externalId: string | null;
  fulfillmentStatus: string | null;
  pickupCode: string | null;
  paid: boolean;
  customer: { name: string | null };
  card: OrderCreatedCard | null;
  /** The campaign (fundraiser) the sale is tagged with, or null. */
  campaign: { id: string; name: string } | null;
  lines: OrderCreatedLine[];
}

/** The only card fields that ever leave the system: never a PAN, expiry, CVC, cryptogram or auth code. */
export interface OrderCreatedCard {
  brand: string | null;
  last4: string | null;
  /** The processor's transaction reference. */
  reference: string | null;
}

const LAST4 = /^\d{4}$/;

function cardFor(created: CreatedOrderLike): OrderCreatedCard | null {
  const reference = typeof created.cardTransactionId === 'string' ? created.cardTransactionId : null;
  const receipt = (created.cardReceipt ?? null) as Record<string, unknown> | null;
  if (!reference && !receipt) return null;
  const last4 = receipt?.last4;
  return {
    brand: typeof receipt?.applicationPreferredName === 'string' ? receipt.applicationPreferredName : null,
    last4: typeof last4 === 'string' && LAST4.test(last4) ? last4 : null,
    reference,
  };
}

// Keys that identify a customer's contact details wherever they appear in an event.
const CONTACT_KEYS = new Set(['customerEmail', 'customerPhone', 'email', 'phone']);

/** A copy of an event payload with customer email and phone removed, at any depth. */
export function stripCustomerContact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripCustomerContact);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !CONTACT_KEYS.has(key))
      .map(([key, v]) => [key, stripCustomerContact(v)])
  );
}

interface CreatedOrderLike {
  cardTransactionId?: unknown;
  cardReceipt?: unknown;
  id?: unknown;
  externalSource?: unknown;
  externalId?: unknown;
  fulfillmentStatus?: unknown;
  pickupCode?: unknown;
  paid?: unknown;
  customerName?: unknown;
  payments?: unknown;
  campaign?: { id: string; name: string } | null;
  items?: { kind?: unknown; nameSnapshot?: unknown; quantity?: unknown; notes?: unknown; lineTotal?: unknown; modifiers?: { name?: unknown }[] }[];
}

/** The order as created plus the additive fields in `OrderCreatedData`. */
export function withOrderCreatedData<T extends CreatedOrderLike>(created: T): T & OrderCreatedData {
  const externalSource = (created.externalSource as string | null | undefined) ?? null;
  // The raw card receipt and auth code stay in the database; receivers get `card` instead.
  const { cardReceipt: _receipt, cardAuthCode: _authCode, ...rest } = created as T & { cardAuthCode?: unknown };
  return {
    ...(rest as T),
    // A payment reference (a confirmation or check number) stays with the shop, like the card receipt above.
    ...(Array.isArray(rest.payments)
      ? { payments: rest.payments.map(({ reference: _reference, ...payment }: Record<string, unknown>) => payment) }
      : {}),
    card: cardFor(created),
    orderId: String(created.id),
    source: externalSource ?? 'pos',
    externalSource,
    externalId: (created.externalId as string | null | undefined) ?? null,
    fulfillmentStatus: (created.fulfillmentStatus as string | null | undefined) ?? null,
    pickupCode: (created.pickupCode as string | null | undefined) ?? null,
    paid: created.paid !== false,
    customer: { name: (created.customerName as string | null | undefined) ?? null },
    campaign: created.campaign ?? null,
    lines: (created.items ?? []).map((item) => ({
      kind: item.kind === 'donation' ? ('donation' as const) : ('item' as const),
      name: String(item.nameSnapshot ?? ''),
      quantity: Number(item.quantity),
      modifiers: (item.modifiers ?? []).map((m) => ({ name: String(m.name) })),
      note: (item.notes as string | null | undefined) || null,
      lineTotal: Number(item.lineTotal),
    })),
  };
}

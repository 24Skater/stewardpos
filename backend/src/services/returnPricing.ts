import { ValidationError } from '../utils/errors';
import { toCents, toDollars, type LineTaxDetail } from './pricing';
import type { OrderTaxLineInput } from '../adapters/db/types';
import { GIFT_CARD_LINE_ID } from '../adapters/db/giftCardLedger';
import { DONATION_LINE_ID } from '../adapters/db/donations';

/**
 * Server-side repricing for a return.
 *
 * The mirror of `repriceOrder`, and the more dangerous direction: a sale
 * mispriced downwards costs the store margin, a refund mispriced upwards hands
 * over cash. Return creation used to fetch the original order only to check it
 * existed, then store whatever line prices and totals the request supplied — so
 * a return against a $1 order could claim $9,999 and be paid out in full.
 *
 * Nothing about money is taken from the request here. Prices come from the
 * original order's lines, quantities are bounded by what was actually sold and
 * not already returned, and the totals are recomputed in integer cents.
 */

export interface OriginalOrderItem {
  id: string;
  productId: string;
  variantId?: string;
  nameSnapshot: string;
  size?: string;
  color?: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  /** Cents of tax charged on this line; null/absent on lines sold before the snapshot existed. */
  taxCents?: number | null;
  taxDetail?: LineTaxDetail[] | null;
}

export interface OriginalOrder {
  id: string;
  subtotal: number;
  discountTotal?: number;
  taxTotal: number;
  total: number;
  /** Included in `total`. */
  tip?: number;
  items?: OriginalOrderItem[];
}

/** A prior return against the same order, used to bound what is left. */
export interface PriorReturn {
  status?: string;
  items?: Array<{ originalOrderItemId?: string; returnQuantity: number }>;
}

/** What the caller asks to return. Only identifiers, quantities, and notes. */
export interface RequestedReturnLine {
  originalOrderItemId?: string;
  productId?: string;
  returnQuantity: number;
  condition?: string;
  notes?: string;
}

export interface PricedReturnLine {
  originalOrderItemId: string;
  productId: string;
  variantId?: string;
  nameSnapshot: string;
  size?: string;
  color?: string;
  originalQuantity: number;
  returnQuantity: number;
  unitPrice: number;
  lineTotal: number;
  condition: string;
  notes?: string;
}

export interface PricedReturn {
  items: PricedReturnLine[];
  subtotal: number;
  taxTotal: number;
  /** The share of the order's tip going back, in dollars. */
  tip: number;
  total: number;
  /** Negative per-rate rows for order_tax_lines; empty for legacy orders. */
  taxLines: OrderTaxLineInput[];
}

/**
 * Cumulative share of `amount` after `k` of `n` units: the refund for a slice is
 * share(after) - share(before). Slices telescope, so any split of the units sums to
 * exactly `amount` and the last unit takes the rounding remainder.
 */
function share(amount: number, k: number, n: number): number {
  return Math.round((amount * k) / n);
}

/**
 * A return that has been rejected never happened, so it does not consume
 * quantity. Everything else — pending, approved, completed — does, which stops
 * the same item being submitted twice while the first is still awaiting
 * approval.
 */
function consumesQuantity(priorReturn: PriorReturn): boolean {
  return priorReturn.status !== 'rejected';
}

/** How much of each order line has already been returned. */
function alreadyReturned(priorReturns: PriorReturn[]): Map<string, number> {
  const used = new Map<string, number>();

  for (const priorReturn of priorReturns) {
    if (!consumesQuantity(priorReturn)) continue;

    for (const item of priorReturn.items ?? []) {
      if (!item.originalOrderItemId) continue;
      used.set(
        item.originalOrderItemId,
        (used.get(item.originalOrderItemId) ?? 0) + item.returnQuantity
      );
    }
  }

  return used;
}

/**
 * Price a return against the order it came from.
 *
 * Throws {@link ValidationError} — a 400 — when a line does not correspond to
 * something that was sold and is still returnable.
 *
 * Tax is apportioned by value rather than recomputed from the current tax rate:
 * a refund should return what the customer actually paid, and the rate may have
 * changed since the sale.
 */
export function repriceReturn(
  order: OriginalOrder,
  requested: RequestedReturnLine[],
  priorReturns: PriorReturn[] = [],
  options: { restockingFee?: number } = {}
): PricedReturn {
  const orderLines = order.items ?? [];
  if (orderLines.length === 0) {
    throw new ValidationError('That order has no items to return');
  }
  if (requested.length === 0) {
    throw new ValidationError('A return needs at least one item');
  }

  const used = alreadyReturned(priorReturns);
  const byId = new Map(orderLines.map((line) => [line.id, line]));

  // Summed per order line first, so two requested lines against the same sold
  // line cannot each pass a check the pair would fail.
  const wantedPerLine = new Map<string, number>();
  for (const line of requested) {
    const key = line.originalOrderItemId ?? '';
    wantedPerLine.set(key, (wantedPerLine.get(key) ?? 0) + line.returnQuantity);
  }

  const items: PricedReturnLine[] = [];
  let subtotalCents = 0;
  let donationReturnCents = 0;
  // Stored per-line tax exists only if every line carries it (a sale writes all or none).
  const hasLineTax = orderLines.every((l) => l.taxCents !== null && l.taxCents !== undefined);
  const refundByRate = new Map<string, OrderTaxLineInput>();
  const running = new Map(used);
  let lineTaxCents = 0;

  for (const line of requested) {
    if (!Number.isInteger(line.returnQuantity) || line.returnQuantity < 1) {
      throw new ValidationError('Return quantity must be a whole number of at least 1');
    }

    if (!line.originalOrderItemId) {
      throw new ValidationError('Each returned item must name the order line it came from');
    }

    const sold = byId.get(line.originalOrderItemId);
    if (!sold) {
      throw new ValidationError('That item was not part of this order');
    }
    if (sold.productId === GIFT_CARD_LINE_ID) {
      throw new ValidationError('A gift card that was sold cannot be returned. Void the card instead.');
    }

    const remaining = sold.quantity - (used.get(sold.id) ?? 0);
    if (remaining <= 0) {
      throw new ValidationError(`"${sold.nameSnapshot}" has already been returned in full`);
    }

    const wanted = wantedPerLine.get(line.originalOrderItemId) ?? line.returnQuantity;
    if (wanted > remaining) {
      throw new ValidationError(
        `Only ${remaining} of "${sold.nameSnapshot}" can still be returned`
      );
    }

    // The price paid, from the order. Not the request, and not today's catalog
    // price either - a refund returns what the customer handed over.
    const unitCents = toCents(sold.unitPrice);
    const lineCents = unitCents * line.returnQuantity;
    subtotalCents += lineCents;
    if (sold.productId === DONATION_LINE_ID) donationReturnCents += lineCents;

    if (hasLineTax) {
      const before = running.get(sold.id) ?? 0;
      const after = before + line.returnQuantity;
      for (const d of sold.taxDetail ?? []) {
        const cents = share(d.cents, after, sold.quantity) - share(d.cents, before, sold.quantity);
        const taxable = share(d.taxableCents, after, sold.quantity) - share(d.taxableCents, before, sold.quantity);
        const key = `${d.rateId ?? ''}|${d.name}|${d.rateBps}`;
        const row = refundByRate.get(key) ?? {
          rateId: d.rateId, name: d.name, rateBps: d.rateBps, taxableCents: 0, taxCents: 0,
        };
        refundByRate.set(key, {
          ...row,
          taxableCents: row.taxableCents - taxable,
          taxCents: row.taxCents - cents,
        });
        lineTaxCents += cents;
      }
      running.set(sold.id, after);
    }

    items.push({
      originalOrderItemId: sold.id,
      productId: sold.productId,
      variantId: sold.variantId,
      nameSnapshot: sold.nameSnapshot,
      size: sold.size,
      color: sold.color,
      originalQuantity: sold.quantity,
      returnQuantity: line.returnQuantity,
      unitPrice: toDollars(unitCents),
      lineTotal: toDollars(lineCents),
      condition: line.condition ?? 'good',
      notes: line.notes,
    });
  }

  // Stored per-line tax when the sale recorded it; otherwise (legacy orders) the
  // share of the order's tax by subtotal. Neither reads today's rates.
  const orderSubtotalCents = toCents(order.subtotal);
  const orderTaxCents = toCents(order.taxTotal);
  const taxCents = hasLineTax
    ? lineTaxCents
    : orderSubtotalCents > 0
      ? Math.round((orderTaxCents * subtotalCents) / orderSubtotalCents)
      : 0;

  // Inclusive prices already contain the tax, so it is reported but not added on top.
  const isInclusive =
    hasLineTax &&
    orderTaxCents > 0 &&
    toCents(order.total) - toCents(order.tip ?? 0) ===
      orderSubtotalCents - toCents(order.discountTotal ?? 0);
  const taxToPayCents = isInclusive ? 0 : taxCents;

  // Tip follows the same telescoping rule on cumulative returned value.
  // A donation is outside the tip's base (tips are on the sale, not the gift), so it takes no tip share back.
  const tipCents = refundedTipCents(
    order,
    orderLines.filter((l) => l.productId !== DONATION_LINE_ID),
    used,
    subtotalCents - donationReturnCents
  );

  const feeCents = Math.min(
    Math.max(toCents(options.restockingFee ?? 0), 0),
    subtotalCents + taxToPayCents + tipCents
  );

  return {
    items,
    subtotal: toDollars(subtotalCents),
    taxTotal: toDollars(taxCents),
    tip: toDollars(tipCents),
    total: toDollars(subtotalCents + taxToPayCents + tipCents - feeCents),
    taxLines: [...refundByRate.values()],
  };
}

/** tip x returned value / order value, cumulative across returns, so the last return takes the remainder. */
function refundedTipCents(
  order: OriginalOrder,
  orderLines: OriginalOrderItem[],
  used: Map<string, number>,
  returningCents: number
): number {
  const tipCents = toCents(order.tip ?? 0);
  const orderCents = orderLines.reduce((sum, l) => sum + toCents(l.unitPrice) * l.quantity, 0);
  if (tipCents === 0 || orderCents === 0) return 0;
  const priorCents = orderLines.reduce((sum, l) => sum + toCents(l.unitPrice) * (used.get(l.id) ?? 0), 0);
  return share(tipCents, priorCents + returningCents, orderCents) - share(tipCents, priorCents, orderCents);
}

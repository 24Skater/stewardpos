import { ValidationError } from '../utils/errors';
import type { ProductModifierGroup, OrderItemModifier } from '../adapters/db/types';
import { allocateCents, computeTax, type TaxContext, type TaxByRate } from './taxEngine';
import { GIFT_CARD_LINE_ID } from '../adapters/db/giftCardLedger';
import { DONATION_LINE_ID } from '../adapters/db/donations';

/**
 * Server-side repricing for a sale.
 *
 * The register posts what it believes a sale costs. Before this existed the API
 * simply stored those numbers, so anyone able to shape a request — a tampered
 * client, a stale one, curl — could buy a $40 item for a penny. Nothing the
 * client sends about money is trusted here: prices come from the catalog, tax
 * from settings, and the totals are recomputed.
 *
 * **Integer cents throughout.** Floating-point dollars do not survive the
 * arithmetic a receipt needs: `0.1 + 0.2 !== 0.3`, and a percentage tax over a
 * dozen lines drifts by a cent or two, which is exactly the sort of discrepancy
 * that shows up in a till count and nowhere else. Amounts convert back to
 * dollars only at the boundary, because that is what the DTOs and the DECIMAL
 * columns speak.
 */

/**
 * Dollars (as JSON carries them) to integer cents.
 *
 * The multiplication is itself floating-point, so this is not exact for every
 * conceivable input - `0.145 * 100` is `14.4999...` and rounds down to 14. That
 * is unavoidable while the wire format is a JSON number of dollars, and it does
 * not matter in practice because prices carry at most two decimals. What the
 * cents representation buys is that everything *after* this point - multiplying
 * by quantity, summing lines, applying tax - is exact integer arithmetic, which
 * is where the drift that shows up in a till count actually comes from.
 */
export function toCents(dollars: number): number {
  return Math.round(dollars * 100);
}

/** Integer cents back to dollars for the API boundary. */
export function toDollars(cents: number): number {
  return cents / 100;
}

/** A catalog variant as the pricing rules need it. */
export interface PriceableVariant {
  id: string;
  size?: string | null;
  color?: string | null;
  priceOverride?: number | null;
  priceDelta?: number | null;
  stock: number;
  enabled?: boolean;
}

export interface PriceableProduct {
  id: string;
  name: string;
  basePrice: number;
  taxClassId?: string | null;
  soldOut?: boolean;
  /** Groups bound to the product, overrides applied. Absent means none. */
  modifierGroups?: ProductModifierGroup[];
  openPrice?: boolean;
  openPriceMinCents?: number | null;
  openPriceMaxCents?: number | null;
  variants?: PriceableVariant[];
}

/** What the client asks to buy. Only the identifiers and quantity are believed. */
export interface RequestedLine {
  productId: string;
  variantId?: string;
  quantity: number;
  notes?: string;
  /** Option ids only: names and deltas come from the catalog. */
  modifierOptionIds?: string[];
  /** Set only by `resolveOpenPrices` after its checks; replaces the catalog price. */
  unitPriceCents?: number;
}

export interface PricedLine {
  productId: string;
  /** 'donation' for the donation line, else 'item'. */
  kind: 'donation' | 'item';
  variantId?: string;
  nameSnapshot: string;
  size?: string;
  color?: string;
  quantity: number;
  /** Dollars, for the DTO boundary. */
  unitPrice: number;
  lineDiscount: number;
  lineTotal: number;
  notes?: string;
  /** Snapshot of the chosen options; their deltas are already in `unitPrice`. */
  modifiers: OrderItemModifier[];
  /** Set on a service line (documents only); `productId` is then empty. */
  serviceId?: string;
  /** This line's share of the order's tax, in cents; refunds read it back instead of today's rates. */
  taxCents: number;
  taxDetail: LineTaxDetail[];
}

/** One rate's tax on one line, snapshotted at the sale. */
export interface LineTaxDetail {
  rateId: string | null;
  name: string;
  rateBps: number;
  cents: number;
  /** The line's net (post-discount) value the rate was applied to. */
  taxableCents: number;
}

export interface PricedOrder {
  items: PricedLine[];
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  total: number;
  /** Per-rate breakdown in cents, persisted as order_tax_lines. */
  taxLines: TaxByRate[];
  /** Gift cards sold in this order, in cents: in the total, but not revenue. */
  giftCardSoldCents: number;
  /** The donation on this order, in cents: in the total, but not revenue and never taxed. */
  donationCents: number;
}

/**
 * A variant's price in cents.
 *
 * An override replaces the base price outright; otherwise the delta is added.
 * Mirrors `calculateVariantPrice` on the client, which previews the same figure
 * in the cart — the two must agree or the register shows one price and charges
 * another.
 */
export function variantPriceCents(product: PriceableProduct, variant?: PriceableVariant): number {
  const baseCents = toCents(product.basePrice);
  if (!variant) return baseCents;

  if (variant.priceOverride !== undefined && variant.priceOverride !== null) {
    return toCents(variant.priceOverride);
  }

  return baseCents + toCents(variant.priceDelta ?? 0);
}

/**
 * Check the chosen options against the groups bound to the product.
 *
 * Throws a 400 for an option the product does not offer, a sold-out option,
 * a duplicate, or a group left under its minimum or over its maximum. A
 * required group needs at least one choice even when its minimum is 0.
 */
export function resolveModifiers(product: PriceableProduct, optionIds: string[] = []): OrderItemModifier[] {
  const groups = product.modifierGroups ?? [];
  if (new Set(optionIds).size !== optionIds.length) {
    throw new ValidationError('Each option can be chosen once');
  }

  const chosen = optionIds.map((id) => {
    for (const group of groups) {
      const option = group.options.find((candidate) => candidate.id === id);
      if (option) return { group, option };
    }
    throw new ValidationError(`That option is not available for "${product.name}"`);
  });

  for (const { option } of chosen) {
    if (option.soldOut) throw new ValidationError(`"${option.name}" is sold out`);
  }

  for (const group of groups) {
    const count = chosen.filter((c) => c.group.groupId === group.groupId).length;
    const min = group.isRequired ? Math.max(group.minSelections, 1) : group.minSelections;
    if (count < min) throw new ValidationError(`Choose at least ${min} for "${group.name}" on "${product.name}"`);
    if (group.maxSelections !== null && count > group.maxSelections) {
      throw new ValidationError(`Choose at most ${group.maxSelections} for "${group.name}" on "${product.name}"`);
    }
  }

  return chosen.map(({ option }) => ({ optionId: option.id, name: option.name, priceDelta: option.priceDelta }));
}

/** A service already resolved from the catalog by the document pricer; priced here only for tax. */
export interface ServiceLine {
  serviceId: string;
  name: string;
  /** May be fractional (hours); the line total is already rounded to cents. */
  quantity: number;
  unitCents: number;
  lineCents: number;
}

export interface RepriceOptions {
  /** Fractional rate, e.g. 0.08 for 8%. Taken from store settings, never the client. */
  taxRate: number;
  /** Configured tax rules; absent means the single `taxRate` applies to everything. */
  tax?: TaxContext;
  /**
   * Discount the caller asks to apply, in dollars.
   *
   * Still client-supplied: validating each applied discount against the discount
   * catalog is the remaining half of this work. It is clamped to the subtotal so
   * a sale can never go negative, but a caller able to forge a request can still
   * ask for a full discount. Treat as "not yet authoritative".
   */
  requestedDiscount?: number;
  /**
   * Gift cards sold in this sale, one amount in cents each. Their lines follow the catalog lines;
   * they are never taxed (`nonTaxable`) and never discounted, and the discount clamps to the
   * catalog subtotal only.
   */
  giftCardCents?: number[];
  /** A donation on this sale: one line, never taxed or discounted. The caller has validated the amount against the store's limits. */
  donation?: { cents: number; label: string };
  /**
   * Services on a quote or invoice. They join the same tax pass as the products (default tax class,
   * discountable), so rounding and rate grouping match a register sale of the same lines.
   */
  serviceLines?: ServiceLine[];
}

/**
 * Reprice a sale from the catalog.
 *
 * Throws {@link ValidationError} — a 400, not a 500 — when a line references
 * something that is not sellable: an unknown product or variant, a disabled
 * variant, or more units than are in stock. Refusing to oversell here is what
 * keeps two registers from selling the same last item.
 */
export function repriceOrder(
  requested: RequestedLine[],
  products: Map<string, PriceableProduct>,
  options: RepriceOptions
): PricedOrder {
  const giftCardCents = options.giftCardCents ?? [];
  const serviceLines = options.serviceLines ?? [];
  if (requested.length === 0 && giftCardCents.length === 0 && serviceLines.length === 0 && !options.donation) {
    throw new ValidationError('An order needs at least one item');
  }

  // Quantities are summed per variant first: two lines for the same variant must
  // be checked against stock together, or each passes on its own and the pair
  // oversells.
  const totalPerVariant = new Map<string, number>();
  for (const line of requested) {
    const key = `${line.productId}:${line.variantId ?? ''}`;
    totalPerVariant.set(key, (totalPerVariant.get(key) ?? 0) + line.quantity);
  }

  const items: PricedLine[] = [];
  const lineCents: number[] = [];
  let subtotalCents = 0;

  for (const line of requested) {
    if (!Number.isInteger(line.quantity) || line.quantity < 1) {
      throw new ValidationError('Item quantity must be a whole number of at least 1');
    }

    const product = products.get(line.productId);
    if (!product) {
      throw new ValidationError(`Product ${line.productId} is no longer available`);
    }

    if (product.soldOut) {
      throw new ValidationError(`"${product.name}" is sold out`);
    }

    let variant: PriceableVariant | undefined;
    if (line.variantId) {
      variant = (product.variants ?? []).find((candidate) => candidate.id === line.variantId);
      if (!variant) {
        throw new ValidationError(`That option of "${product.name}" is no longer available`);
      }
      if (variant.enabled === false) {
        throw new ValidationError(`That option of "${product.name}" is not for sale`);
      }

      const wanted = totalPerVariant.get(`${line.productId}:${line.variantId}`) ?? line.quantity;
      if (wanted > variant.stock) {
        throw new ValidationError(
          `Only ${variant.stock} of "${product.name}" left in stock`
        );
      }
    }

    // Deltas join the unit price here, ahead of discounts and tax, so both see them.
    const modifiers = resolveModifiers(product, line.modifierOptionIds);
    const unitCents =
      (line.unitPriceCents ?? variantPriceCents(product, variant)) + modifiers.reduce((sum, m) => sum + toCents(m.priceDelta), 0);
    if (unitCents < 0) {
      throw new ValidationError(`The chosen options make "${product.name}" cost less than nothing`);
    }
    const lineTotalCents = unitCents * line.quantity;
    lineCents.push(lineTotalCents);
    subtotalCents += lineTotalCents;

    items.push({
      productId: product.id,
      kind: 'item',
      variantId: line.variantId,
      // Snapshotted from the catalog, not from the request: the receipt has to
      // name what was actually sold. Size and colour come from the variant for
      // the same reason - they are what distinguishes one line from another on a
      // printed receipt.
      nameSnapshot: product.name,
      size: variant?.size ?? undefined,
      color: variant?.color ?? undefined,
      quantity: line.quantity,
      unitPrice: toDollars(unitCents),
      lineDiscount: 0,
      lineTotal: toDollars(lineTotalCents),
      notes: line.notes,
      modifiers,
      taxCents: 0,
      taxDetail: [],
    });
  }

  for (const service of serviceLines) {
    lineCents.push(service.lineCents);
    subtotalCents += service.lineCents;
    items.push({
      productId: '',
      kind: 'item',
      serviceId: service.serviceId,
      nameSnapshot: service.name,
      quantity: service.quantity,
      unitPrice: toDollars(service.unitCents),
      lineDiscount: 0,
      lineTotal: toDollars(service.lineCents),
      modifiers: [],
      taxCents: 0,
      taxDetail: [],
    });
  }

  const catalogSubtotalCents = subtotalCents;
  for (const cents of giftCardCents) {
    if (!Number.isInteger(cents) || cents < 1) {
      throw new ValidationError('A gift card amount must be a whole number of cents of at least 1');
    }
    lineCents.push(cents);
    subtotalCents += cents;
    items.push({
      productId: GIFT_CARD_LINE_ID,
      kind: 'item',
      variantId: GIFT_CARD_LINE_ID,
      nameSnapshot: 'Gift card',
      quantity: 1,
      unitPrice: toDollars(cents),
      lineDiscount: 0,
      lineTotal: toDollars(cents),
      modifiers: [],
      taxCents: 0,
      taxDetail: [],
    });
  }
  const giftSoldCents = subtotalCents - catalogSubtotalCents;
  const donationCents = options.donation?.cents ?? 0;
  if (options.donation) {
    lineCents.push(donationCents);
    subtotalCents += donationCents;
    items.push({
      productId: DONATION_LINE_ID,
      kind: 'donation',
      variantId: DONATION_LINE_ID,
      nameSnapshot: options.donation.label,
      quantity: 1,
      unitPrice: toDollars(donationCents),
      lineDiscount: 0,
      lineTotal: toDollars(donationCents),
      modifiers: [],
      taxCents: 0,
      taxDetail: [],
    });
  }
  // Gift cards and the donation follow the catalog lines: neither is discounted or taxed.
  const isGiftLine = (i: number) => i >= requested.length + serviceLines.length;

  const discountCents = Math.min(
    Math.max(toCents(options.requestedDiscount ?? 0), 0),
    catalogSubtotalCents
  );
  const taxableCents = subtotalCents - discountCents;
  // Discounts come off before tax, spread over the catalog lines in proportion to their value.
  const discounts = allocateCents(discountCents, lineCents.map((c, i) => (isGiftLine(i) ? 0 : c)));
  const ctx: TaxContext = options.tax ?? {
    mode: 'exclusive',
    rounding: 'order',
    defaultTaxable: true,
    classes: [],
    rates: [],
    legacyRateBps: 0,
  };
  const tax = computeTax(
    items.map((item, i) => ({
      lineId: String(i),
      netCents: lineCents[i] - discounts[i],
      taxClassId: products.get(item.productId)?.taxClassId,
      nonTaxable: isGiftLine(i),
    })),
    { ...ctx, legacyRateBps: Math.round(options.taxRate * 10000) }
  );

  const applied = new Map(tax.byRate.map((r) => [r.rateId, r]));
  tax.lines.forEach((result, i) => {
    items[i].taxCents = result.taxCents;
    items[i].taxDetail = result.rates.map((r) => {
      // Every rate on a line is in byRate: the engine builds both from the same groups.
      const { name, rateBps } = applied.get(r.rateId) as TaxByRate;
      return { rateId: r.rateId, name, rateBps, cents: r.cents, taxableCents: lineCents[i] - discounts[i] };
    });
  });

  return {
    items,
    subtotal: toDollars(subtotalCents),
    discountTotal: toDollars(discountCents),
    taxTotal: toDollars(tax.totalTaxCents),
    // Inclusive prices already contain the tax.
    total: toDollars(ctx.mode === 'inclusive' ? taxableCents : taxableCents + tax.totalTaxCents),
    taxLines: tax.byRate,
    giftCardSoldCents: giftSoldCents,
    donationCents,
  };
}

/**
 * What a cash customer gets back.
 *
 * In cents, like everything else here: `19.99 - 19.99` is not reliably `0` in
 * floating-point dollars, and "change" is the one figure a cashier counts into
 * someone's hand, so a stray fraction of a penny is not academic.
 *
 * Throws when the tender is short. That is a 400, not a rounding decision — a
 * sale that has not been paid for should not complete, and silently treating a
 * shortfall as zero change would record the difference as revenue that never
 * arrived.
 */
export function calculateChange(totalDollars: number, tenderedDollars: number): number {
  const totalCents = toCents(totalDollars);
  const tenderedCents = toCents(tenderedDollars);

  if (tenderedCents < totalCents) {
    throw new ValidationError(
      `That is $${toDollars(totalCents - tenderedCents).toFixed(2)} short of the total`
    );
  }

  return toDollars(tenderedCents - totalCents);
}

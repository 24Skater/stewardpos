import { z } from 'zod';
import db from './database';
import { isFeatureOn } from './features';
import { ForbiddenError } from '../utils/errors';
import {
  repriceOrder,
  toCents,
  toDollars,
  type PriceableProduct,
  type PricedLine,
  type ServiceLine,
} from './pricing';
import type { TaxByRate, TaxContext } from './taxEngine';
import {
  validateAppliedDiscounts,
  type AppliedDiscountRequest,
  type ValidatedDiscount,
} from './discountPricing';
import { resolveTipCents, type TipRequest } from './tips';
import { resolveOpenPrices, type OpenPriceLine } from './openPrice';
import { GIFT_CARD_MAX_CENTS } from './giftCards';
import { resolveDonation, type DonationRequest } from './donations';
import { ValidationError } from '../utils/errors';
import { loyaltyFor, type LoyaltyRequest } from '../loyalty';
import { activeMembershipFor, membershipDiscounts } from './membershipBenefits';
import type { BenefitUse } from '../adapters/db/memberships';

/**
 * Pricing a cart authoritatively, for every caller that needs a total.
 *
 * Lifted out of the orders route so the card terminal can use it too. That
 * matters more than tidiness: the register used to compute the charge amount in
 * the browser and post it, and the route accepted any positive integer. Pricing
 * here means the figure quoted, the figure charged, and the figure recorded all
 * come from one function by construction — two implementations would drift, and
 * the failure mode is a card charged one amount while the order records another.
 *
 * Everything the client said about money is discarded: prices come from the
 * catalog, tax from settings, and each claimed discount is resolved against the
 * discount catalog.
 */

export const NOTES_MAX = 200;
const MAX_MODIFIER_OPTIONS = 50;
/** Option ids a register picked for one line; validated against the product's groups when priced. */
export const modifierOptionIds = z.array(z.string().min(1)).max(MAX_MODIFIER_OPTIONS);

/**
 * Gift cards sold in a cart, a sibling of `items` rather than a kind of line: the server prices them
 * itself (no catalog product), and they must never be mistaken for one. 1 cent to the T-19 maximum.
 */
export const giftCardSalesSchema = z
  .array(z.object({ amountCents: z.number().int().min(1).max(GIFT_CARD_MAX_CENTS) }).strict())
  .max(20);
export type GiftCardSales = z.infer<typeof giftCardSalesSchema>;

export interface CartLine {
  productId: string;
  variantId?: string;
  quantity: number;
  /** At most NOTES_MAX characters; enforced by the request schemas. */
  notes?: string;
  modifierOptionIds?: string[];
  /** Cashier-entered unit price; honored only under the rules in `openPrice.ts`. */
  openPriceCents?: number;
}

/**
 * Who is asking, in the only two respects pricing cares about.
 *
 * Passed explicitly rather than as the request, so this can be called from
 * anywhere and tested without one.
 */
export interface PricingActor {
  actingUserId?: string;
  /**
   * Whether this caller may apply an ad-hoc discount. A manual discount has no
   * catalog entry to validate against, so who may grant one is the only control
   * there is.
   */
  mayGrantManualDiscount: boolean;
}

export interface PricedCart {
  items: PricedLine[];
  /** Per-rate tax breakdown in cents. */
  taxLines: TaxByRate[];
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  /** Includes `tip`. */
  total: number;
  tip: number;
  appliedDiscounts: ValidatedDiscount[];
  /** Lines sold at a cashier-entered price, for the sale's audit entry. */
  openPriceLines: OpenPriceLine[];
  /** Points spent on this cart and what the server says they are worth; already inside `discountTotal`. */
  loyaltyRedemption: { customerId: string; points: number; discountCents: number } | null;
  /** Sales net of discounts, excluding tax, tip, gift cards sold and donations: what loyalty earns on, in cents. */
  netSalesCents: number;
  /** Free membership items taken by this cart; the order transaction records them against the period. */
  membershipUse: BenefitUse[];
}

interface TaxSettings {
  taxRateDefault?: number;
  taxMode?: TaxContext['mode'];
  taxRounding?: TaxContext['rounding'];
  taxDefaultTaxable?: boolean;
}

/** The certificate a tax-exempt sale is rung under. Tax itself is never client-supplied. */
export const taxExemptionSchema = z.object({
  certificateNumber: z.string().trim().min(1).max(100),
  reason: z.string().trim().max(500).optional(),
});

export async function priceCart(
  items: CartLine[],
  appliedDiscounts: AppliedDiscountRequest[],
  actor: PricingActor,
  options: { tip?: TipRequest; taxExempt?: boolean; registerAllowsOpenPrice?: boolean; giftCards?: GiftCardSales; donation?: DonationRequest; serviceLines?: ServiceLine[]; loyalty?: LoyaltyRequest; customerId?: string } = {}
): Promise<PricedCart> {
  const adapter = db.getAdapter();

  const catalog = new Map<string, PriceableProduct>();
  for (const productId of new Set(items.map((item) => item.productId))) {
    const product = await adapter.getProductById(productId);
    if (product) catalog.set(productId, product as unknown as PriceableProduct);
  }

  const settings = await adapter.getSettings();
  // Checked where the tax is computed, so no caller (till, terminal) can skip the switch.
  if (options.taxExempt && !isFeatureOn(settings, 'taxExemption')) {
    throw new ForbiddenError('Tax exemption is not enabled for this store');
  }
  const giftCardCents = (options.giftCards ?? []).map((sale) => sale.amountCents);
  if (giftCardCents.length > 0 && !isFeatureOn(settings, 'giftCards')) {
    throw new ForbiddenError('Gift cards are not enabled for this store');
  }
  const donation = resolveDonation(settings as Parameters<typeof resolveDonation>[0], options.donation);
  const cfg = (settings ?? {}) as TaxSettings;
  const taxRate = Number(cfg.taxRateDefault ?? 0);
  const tax: TaxContext = {
    mode: cfg.taxMode ?? 'exclusive',
    rounding: cfg.taxRounding ?? 'order',
    defaultTaxable: cfg.taxDefaultTaxable ?? true,
    classes: await adapter.listTaxClasses(),
    rates: await adapter.listTaxRates(),
    legacyRateBps: 0, // filled from taxRate by repriceOrder
    exempt: options.taxExempt === true,
  };

  const openPriceLines = resolveOpenPrices(
    items,
    catalog,
    settings as Parameters<typeof resolveOpenPrices>[2],
    options.registerAllowsOpenPrice === true
  );
  const openPrices = new Map(openPriceLines.map((line) => [line.index, line.unitPriceCents]));

  const lines = items.map((item, index) => ({
    productId: item.productId,
    variantId: item.variantId,
    quantity: item.quantity,
    notes: item.notes,
    modifierOptionIds: item.modifierOptionIds,
    unitPriceCents: openPrices.get(index),
  }));

  // Priced once without discounts first: a percentage discount needs a subtotal
  // to apply to, and that subtotal has to come from the catalog too.
  const serviceLines = options.serviceLines;
  const undiscounted = repriceOrder(lines, catalog, { taxRate, tax, giftCardCents, donation, serviceLines });

  const asideCents = undiscounted.giftCardSoldCents + undiscounted.donationCents;
  const validated = await validateAppliedDiscounts(appliedDiscounts, adapter, {
    // A gift card or a donation is neither discountable nor a base for a percentage discount.
    subtotalCents: toCents(undiscounted.subtotal) - asideCents,
    actingUserId: actor.actingUserId,
    mayGrantManualDiscount: actor.mayGrantManualDiscount,
  });

  // An active member's benefits come off before tax like any discount; the customer is the one the register picked.
  const customerId = options.customerId ?? options.loyalty?.customerId;
  const membership = customerId ? await activeMembershipFor(customerId) : null;
  const member = membership
    ? membershipDiscounts(membership, undiscounted.items, toCents(undiscounted.subtotal) - asideCents - validated.totalCents)
    : { discounts: [], totalCents: 0, freeUse: [] };

  // Points are worth what the program says, never what the client says; they come off before tax like any discount.
  let loyaltyCents = 0;
  if (options.loyalty?.redeemPoints) {
    loyaltyCents = await loyaltyFor(settings, adapter).quote(options.loyalty.customerId, options.loyalty.redeemPoints);
    const discountable = toCents(undiscounted.subtotal) - asideCents - validated.totalCents - member.totalCents;
    if (loyaltyCents > discountable) {
      throw new ValidationError('Those loyalty points are worth more than what is left to pay');
    }
  }

  const repriced = repriceOrder(lines, catalog, {
    taxRate,
    tax,
    giftCardCents,
    donation,
    serviceLines,
    requestedDiscount: toDollars(validated.totalCents + member.totalCents + loyaltyCents),
  });
  // Tip base is total minus tax (the pre-tax amount in both modes), and not a gift card sold or a donation.
  const tipCents = resolveTipCents(
    options.tip,
    toCents(repriced.total) - toCents(repriced.taxTotal) - asideCents,
    settings as Parameters<typeof resolveTipCents>[2]
  );

  return {
    ...repriced,
    tip: toDollars(tipCents),
    total: toDollars(toCents(repriced.total) + tipCents),
    appliedDiscounts: [...validated.discounts, ...member.discounts],
    membershipUse: member.freeUse,
    openPriceLines,
    loyaltyRedemption:
      loyaltyCents > 0 && options.loyalty?.redeemPoints
        ? { customerId: options.loyalty.customerId, points: options.loyalty.redeemPoints, discountCents: loyaltyCents }
        : null,
    netSalesCents: toCents(repriced.total) - toCents(repriced.taxTotal) - asideCents,
  };
}

/**
 * The two things about a caller that pricing depends on.
 *
 * Typed structurally rather than against the express request, so a service can
 * stay a service and this can be exercised without one.
 */
export function pricingActor(user?: {
  id?: string;
  roles?: Array<{ systemRole?: string; permissions?: { discounts?: { write?: boolean } } }>;
}): PricingActor {
  return {
    actingUserId: user?.id,
    mayGrantManualDiscount: (user?.roles ?? []).some(
      (role) => role.systemRole === 'admin' || role.permissions?.discounts?.write === true
    ),
  };
}

import { z } from 'zod';
import { ValidationError } from '../utils/errors';
import { isFeatureOn, type FeatureSettings } from './features';

/** Store-wide bounds, used when a product sets none: 1 cent up to $1,000. Overridable in settings.config. */
export const DEFAULT_OPEN_PRICE_MIN_CENTS = 1;
export const DEFAULT_OPEN_PRICE_MAX_CENTS = 100_000;

const cents = z.number().int().min(1);

/** Open-price knobs stored in `settings.config`; validated on settings save. */
export const openPriceConfigSchema = z
  .object({ openPriceMinCents: cents.optional(), openPriceMaxCents: cents.optional() })
  .refine(
    (c) => (c.openPriceMinCents ?? DEFAULT_OPEN_PRICE_MIN_CENTS) <= (c.openPriceMaxCents ?? DEFAULT_OPEN_PRICE_MAX_CENTS)
  );

interface OpenPriceSettings extends FeatureSettings {
  config?: { openPriceMinCents?: number; openPriceMaxCents?: number } | null;
}

interface OpenPriceProduct {
  name: string;
  openPrice?: boolean;
  openPriceMinCents?: number | null;
  openPriceMaxCents?: number | null;
}

/** A line whose unit price came from the cashier; the sale audit lists these. */
export interface OpenPriceLine {
  index: number;
  productId: string;
  name: string;
  quantity: number;
  unitPriceCents: number;
}

/**
 * The cashier-entered unit prices in a cart, after every rule has passed.
 *
 * The one place a client number is allowed to become a price. It is honored only
 * when the feature is on, the calling register is marked for it, the product is
 * open-price, and the amount is a whole number inside the product's bounds (or the
 * store's when the product sets none). Everything else is a 400 - including the
 * field on a normal product, and an open-price product with no amount, because
 * an open-price product has no catalog price to fall back to.
 */
export function resolveOpenPrices(
  lines: Array<{ productId: string; quantity: number; openPriceCents?: number }>,
  catalog: Map<string, OpenPriceProduct>,
  settings: OpenPriceSettings | null | undefined,
  registerAllows: boolean
): OpenPriceLine[] {
  const resolved: OpenPriceLine[] = [];
  lines.forEach((line, index) => {
    const product = catalog.get(line.productId);
    // An unknown product is repriceOrder's error to raise.
    if (!product) return;
    const asked = line.openPriceCents;

    if (!product.openPrice) {
      if (asked !== undefined) throw new ValidationError(`"${product.name}" does not take a manual price`);
      return;
    }
    if (asked === undefined) throw new ValidationError(`Enter a price for "${product.name}"`);
    if (!isFeatureOn(settings, 'openPrice')) throw new ValidationError('Open prices are not enabled');
    if (!registerAllows) throw new ValidationError('This register is not set up for manual prices');

    const min = product.openPriceMinCents ?? settings?.config?.openPriceMinCents ?? DEFAULT_OPEN_PRICE_MIN_CENTS;
    const max = product.openPriceMaxCents ?? settings?.config?.openPriceMaxCents ?? DEFAULT_OPEN_PRICE_MAX_CENTS;
    if (!Number.isInteger(asked) || asked < min || asked > max) {
      throw new ValidationError(
        `The price for "${product.name}" must be a whole number of cents from ${min} to ${max}`
      );
    }
    resolved.push({ index, productId: line.productId, name: product.name, quantity: line.quantity, unitPriceCents: asked });
  });
  return resolved;
}

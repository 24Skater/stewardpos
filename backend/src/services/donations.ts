import { z } from 'zod';
import { ForbiddenError, ValidationError } from '../utils/errors';
import { isFeatureOn, type FeatureSettings } from './features';

/** Default one-tap amounts, in cents ($1, $5, $10). */
export const DEFAULT_DONATION_PRESETS_CENTS = [100, 500, 1000];
/** Default most one donation may be, in cents ($1,000). */
export const DEFAULT_DONATION_MAX_CENTS = 100_000;
export const DEFAULT_DONATION_LABEL = 'Donation';
/** A typo guard on the admin's own cap: $100,000. */
const DONATION_CAP_CEILING_CENTS = 10_000_000;

/** Store settings (`settings.config`): preset amounts, the cap, the receipt label and an optional receipt note. */
export const donationConfigSchema = z.object({
  donationPresetsCents: z.array(z.number().int().min(1).max(DONATION_CAP_CEILING_CENTS)).max(8).optional(),
  donationMaxCents: z.number().int().min(1).max(DONATION_CAP_CEILING_CENTS).optional(),
  donationLabel: z.string().trim().min(1).max(40).optional(),
  donationReceiptNote: z.string().trim().max(300).nullable().optional(),
});

/** What the register posts: the amount only. The server checks it and builds the line. */
export const donationRequestSchema = z.object({ amountCents: z.number().int().min(1) }).strict();
export type DonationRequest = z.infer<typeof donationRequestSchema>;

interface DonationSettings extends FeatureSettings {
  config?: z.infer<typeof donationConfigSchema> | null;
}

/**
 * The donation line for a sale, or undefined when none was asked for. Refused when the feature is off or the
 * amount is over the store's cap; the client's own total is never used.
 */
export function resolveDonation(
  settings: DonationSettings | null | undefined,
  request: DonationRequest | undefined
): { cents: number; label: string } | undefined {
  if (!request) return undefined;
  if (!isFeatureOn(settings, 'donations')) throw new ForbiddenError('Donations are not enabled for this store');
  const cap = settings?.config?.donationMaxCents ?? DEFAULT_DONATION_MAX_CENTS;
  if (request.amountCents > cap) {
    throw new ValidationError(`A donation can be at most $${(cap / 100).toFixed(2)}`);
  }
  return { cents: request.amountCents, label: settings?.config?.donationLabel ?? DEFAULT_DONATION_LABEL };
}

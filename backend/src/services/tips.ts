import { z } from 'zod';
import { ValidationError } from '../utils/errors';
import { isFeatureOn, type FeatureSettings } from './features';

/** Largest tip the register will accept: $10,000, a typo guard rather than a business rule. */
export const TIP_MAX_CENTS = 1_000_000;
const BPS_MAX = 10_000;
export const DEFAULT_TIP_PRESETS_BPS = [1500, 1800, 2000];

const bps = z.number().int().min(0).max(BPS_MAX);

/** What the client may ask for. The server turns it into cents; it never sends a total. */
export const tipRequestSchema = z.union([
  z.object({ presetBps: bps }).strict(),
  z.object({ amountCents: z.number().int().min(0).max(TIP_MAX_CENTS) }).strict(),
]);
export type TipRequest = z.infer<typeof tipRequestSchema>;

/** Tip knobs stored in `settings.config`; validated on settings save. */
export const tipConfigSchema = z.object({
  tipPresetsBps: z.array(bps).max(6).optional(),
  tipAllowCustom: z.boolean().optional(),
});

interface TipSettings extends FeatureSettings {
  config?: { tipPresetsBps?: number[]; tipAllowCustom?: boolean } | null;
}

/**
 * Tip in cents, or 0 when none was asked for.
 *
 * `baseCents` is the pre-tax, post-discount amount, so a preset never tips on tax
 * and the tip is never itself taxed (it is added after tax is computed).
 * Half-up rounding in integer cents.
 */
export function resolveTipCents(
  tip: TipRequest | undefined,
  baseCents: number,
  settings: TipSettings | null | undefined
): number {
  if (!tip) return 0;
  if (!isFeatureOn(settings, 'tips')) throw new ValidationError('Tips are not enabled');

  if ('amountCents' in tip) {
    if (settings?.config?.tipAllowCustom === false) {
      throw new ValidationError('Custom tip amounts are not allowed');
    }
    return tip.amountCents;
  }

  const presets = settings?.config?.tipPresetsBps ?? DEFAULT_TIP_PRESETS_BPS;
  if (!presets.includes(tip.presetBps)) throw new ValidationError('That tip percentage is not offered');
  return Math.floor((Math.max(baseCents, 0) * tip.presetBps + 5000) / 10000);
}

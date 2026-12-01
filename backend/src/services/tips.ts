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

/** Largest percent cap an admin may set: 500% of the pre-tax base. */
export const TIP_CAP_MAX_BPS = 50_000;

/**
 * Ceiling on a custom tip: a percent of the pre-tax base, a fixed amount, or none (only the typo guard).
 * Absent means 100% of the pre-tax base, which is what stores had before the cap was configurable.
 */
export const tipCustomCapSchema = z.union([
  z.object({ type: z.literal('percent'), bps: z.number().int().min(0).max(TIP_CAP_MAX_BPS) }).strict(),
  z.object({ type: z.literal('fixed'), cents: z.number().int().min(0).max(TIP_MAX_CENTS) }).strict(),
  z.object({ type: z.literal('none') }).strict(),
]);
export type TipCustomCap = z.infer<typeof tipCustomCapSchema>;
export const DEFAULT_TIP_CUSTOM_CAP: TipCustomCap = { type: 'percent', bps: BPS_MAX };

/** Tip knobs stored in `settings.config`; validated on settings save. */
export const tipConfigSchema = z.object({
  tipPresetsBps: z.array(bps).max(6).optional(),
  tipAllowCustom: z.boolean().optional(),
  tipCustomCap: tipCustomCapSchema.optional(),
});

interface TipSettings extends FeatureSettings {
  config?: { tipPresetsBps?: number[]; tipAllowCustom?: boolean; tipCustomCap?: TipCustomCap } | null;
}

const percentOf = (baseCents: number, rateBps: number): number =>
  Math.floor((Math.max(baseCents, 0) * rateBps + 5000) / 10000);

/** Most a custom tip may be on a sale with this pre-tax base, in cents. */
export function customTipCapCents(settings: TipSettings | null | undefined, baseCents: number): number {
  const cap = settings?.config?.tipCustomCap ?? DEFAULT_TIP_CUSTOM_CAP;
  const cents = cap.type === 'percent' ? percentOf(baseCents, cap.bps) : cap.type === 'fixed' ? cap.cents : TIP_MAX_CENTS;
  return Math.min(cents, TIP_MAX_CENTS);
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
    if (tip.amountCents > customTipCapCents(settings, baseCents)) {
      throw new ValidationError('That tip is more than the shop allows');
    }
    return tip.amountCents;
  }

  const presets = settings?.config?.tipPresetsBps ?? DEFAULT_TIP_PRESETS_BPS;
  if (!presets.includes(tip.presetBps)) throw new ValidationError('That tip percentage is not offered');
  return percentOf(baseCents, tip.presetBps);
}

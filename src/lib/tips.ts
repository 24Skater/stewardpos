/** What the register may ask for; the server turns it into cents and re-checks it. */
export type TipRequest = { presetBps: number } | { amountCents: number };

export const DEFAULT_TIP_PRESETS_BPS = [1500, 1800, 2000];

/**
 * Tip in dollars for a preview. `baseDollars` is the pre-tax, post-discount
 * amount, the same base the server uses; half-up in integer cents.
 */
export function tipDollarsFor(tip: TipRequest | null, baseDollars: number): number {
  if (!tip) return 0;
  if ('amountCents' in tip) return tip.amountCents / 100;
  const baseCents = Math.max(Math.round(baseDollars * 100), 0);
  return Math.floor((baseCents * tip.presetBps + 5000) / 10000) / 100;
}

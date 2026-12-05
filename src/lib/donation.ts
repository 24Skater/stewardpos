/** Mirrors the server defaults in `backend/src/services/donations.ts`, which re-checks every amount. */
export const DEFAULT_DONATION_PRESETS_CENTS = [100, 500, 1000];
export const DEFAULT_DONATION_MAX_CENTS = 100_000;

/**
 * What it takes to bring a total up to the next whole dollar, or null when it is already whole.
 * `totalCents` is the sale before any donation (and before a tip): only the register asks, the
 * server still checks the amount it is sent against the store's minimum and cap.
 */
export function roundUpCents(totalCents: number): number | null {
  const remainder = totalCents % 100;
  return totalCents > 0 && remainder !== 0 ? 100 - remainder : null;
}

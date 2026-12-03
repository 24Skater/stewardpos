import type { DailySummary } from '../services/journal';

/**
 * Posting a day's journal to an accounting system, behind a port so QuickBooks (T-40) and the import
 * files (T-67) plug in without the journal knowing about them.
 */
export interface AccountingPort {
  /** False for the placeholder used when no provider is configured. */
  readonly enabled: boolean;
  /** Posts one balanced day; the same date posted twice must not duplicate it at the provider. */
  postDailySummary(summary: DailySummary): Promise<{ externalRef: string | null }>;
  testConnection(): Promise<{ ok: boolean; message: string }>;
}

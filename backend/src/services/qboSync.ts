import db from './database';
import logger from '../utils/logger';
import { buildDailySummary } from './journal';
import { dateInZone } from './invoices';
import { QBO, QuickBooksOnline } from '../accounting/QuickBooksOnline';
import type { AccountingPort } from '../accounting/AccountingPort';

/** Hourly: a day that failed is retried on the next pass, and a posted day is never sent twice. */
export const QBO_POST_SWEEP_MS = 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The day before `today`, as YYYY-MM-DD (dates are calendar arithmetic, no zone involved). */
const dayBefore = (today: string): string => new Date(Date.parse(`${today}T00:00:00Z`) - DAY_MS).toISOString().slice(0, 10);

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 500);

/**
 * The daily post for the current org (run inside `forEachOrg`). Posts yesterday in the org's own time zone,
 * plus any earlier day still pending or failed, once each: a day already `posted` in the sync log is never
 * sent again, and a failure is recorded and retried by the next run. Returns how many days were posted.
 */
export async function postPendingDays(
  now: number = Date.now(),
  port: AccountingPort = new QuickBooksOnline(),
): Promise<number> {
  const adapter = db.getAdapter();
  const connection = await adapter.getAccountingConnection(QBO);
  if (!connection?.connectedAt) return 0;

  const settings = (await adapter.getSettings()) as { timezone?: string } | null;
  const yesterday = dayBefore(dateInZone(now, settings?.timezone));
  const logged = await adapter.listAccountingSyncs(QBO);
  const done = new Set(logged.filter((s) => s.status === 'posted').map((s) => s.businessDate));
  const retry = logged.filter((s) => s.status !== 'posted' && s.businessDate < yesterday).map((s) => s.businessDate);
  const days = [...new Set([...retry, yesterday])].filter((d) => !done.has(d)).sort();

  let posted = 0;
  for (const date of days) {
    await adapter.recordAccountingSync({ provider: QBO, businessDate: date, status: 'pending', externalRef: null, error: null });
    try {
      const summary = await buildDailySummary(date);
      const { externalRef } = summary.lines.length > 0 ? await port.postDailySummary(summary) : { externalRef: null };
      await adapter.recordAccountingSync({ provider: QBO, businessDate: date, status: 'posted', externalRef, error: null });
      posted++;
    } catch (error) {
      logger.error(`QuickBooks post for ${date} failed: ${messageOf(error)}`);
      await adapter.recordAccountingSync({ provider: QBO, businessDate: date, status: 'failed', externalRef: null, error: messageOf(error) });
    }
  }
  return posted;
}

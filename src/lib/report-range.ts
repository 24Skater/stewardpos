import type { ReportRangeQuery } from './api';
import { formatInstant, fromZonedInput } from './timeClockFormat';

/**
 * The reporting period a screen is showing.
 *
 * Kept as a pure function of "now" so it can be tested without a clock and so
 * every report screen resolves a preset the same way. Two screens labelled
 * "Last 7 Days" that disagree about which seven days is exactly the class of
 * discrepancy the server-side reporting work exists to remove.
 */
export type ReportPeriod = 'today' | '7days' | '30days' | 'custom';

/** The most days one report may cover; the server refuses more. */
export const MAX_REPORT_DAYS = 366;

export const PERIOD_LABELS: Record<Exclude<ReportPeriod, 'custom'>, string> = {
  today: 'Today',
  '7days': 'Last 7 Days',
  '30days': 'Last 30 Days',
};

/**
 * A calendar day is a day in the store's time zone (settings.timezone), the same zone the server
 * buckets sales by and the books use; a blank or unknown zone is UTC. The server resolves the
 * `YYYY-MM-DD` dates a screen sends in that zone, so a screen only has to name the right days.
 */
export function toDateInput(ms: number, timeZone?: string): string {
  if (!Number.isFinite(ms)) return '';
  try {
    return formatInstant(new Date(ms).toISOString(), timeZone || 'UTC').slice(0, 10);
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

/** Whether the runtime knows this IANA zone; a blank zone means UTC and is fine. */
export function isKnownTimeZone(timeZone: string | undefined): boolean {
  if (!timeZone) return true;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** `YYYY-MM-DD` moved by whole days; pure calendar arithmetic, no zone involved. */
export function shiftDay(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The instant a store day starts, for the screens that filter rows already in the browser. */
export function startOfStoreDay(date: string, timeZone?: string): number {
  try {
    return Date.parse(fromZonedInput(`${date}T00:00`, timeZone || 'UTC'));
  } catch {
    return Date.parse(`${date}T00:00:00.000Z`);
  }
}

/** The last millisecond of a store day (the next day starts one millisecond later). */
export function endOfStoreDay(date: string, timeZone?: string): number {
  return startOfStoreDay(shiftDay(date, 1), timeZone) - 1;
}

/**
 * Resolve a preset to the `?from=&to=` the API takes.
 *
 * Whole store days, not rolling windows: "Last 7 Days" means the last seven calendar
 * days including today, so the figure does not change simply because an hour
 * passed. Both ends are inclusive, which is how the API reads them.
 */
export function periodRange(period: ReportPeriod, now: number = Date.now(), timeZone?: string): ReportRangeQuery {
  const to = toDateInput(now, timeZone);

  switch (period) {
    case 'today':
      return { from: to, to };
    case '7days':
      return { from: shiftDay(to, -6), to };
    case '30days':
    case 'custom':
    default:
      return { from: shiftDay(to, -29), to };
  }
}

/** A period as a human phrase, for a report header or an exported PDF. */
export function describeRange(range: ReportRangeQuery): string {
  if (!range.from || !range.to) return 'All time';
  return range.from === range.to ? range.from : `${range.from} to ${range.to}`;
}

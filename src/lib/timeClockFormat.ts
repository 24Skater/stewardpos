import type { TimeEntry } from '@/lib/api';

/** Pure helpers for the time clock screens. Instants arrive as ISO UTC; people read the store timezone. */

const pad = (n: number) => String(n).padStart(2, '0');

export function formatHours(minutes: number): string {
  return `${Math.floor(minutes / 60)}h ${pad(minutes % 60)}m`;
}

export function formatInstant(iso: string | null, tz: string): string {
  if (!iso) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  })
    .format(new Date(iso))
    .replace(',', '');
}

/** `YYYY-MM-DDTHH:mm` of an instant in `tz`, the value a datetime-local input holds. */
export function toZonedInput(iso: string | null, tz: string): string {
  return formatInstant(iso, tz).replace(' ', 'T');
}

function offsetMs(tz: string, utcMs: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(utcMs));
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second')) - Math.floor(utcMs / 1000) * 1000;
}

/** The ISO UTC instant for a `YYYY-MM-DDTHH:mm` wall-clock time in `tz`; two passes honour a DST change. */
export function fromZonedInput(value: string, tz: string): string {
  const [date, time] = value.split('T');
  const [y, m, d] = date.split('-').map(Number);
  const [h, min] = time.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, h, min);
  return new Date(guess - offsetMs(tz, guess - offsetMs(tz, guess))).toISOString();
}

/** Stop a spreadsheet running a cell as a formula: prefix a quote when it starts with = + - @ tab or CR. */
export function csvSafe(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

export const CSV_HEADERS = ['Name', 'Date', 'Clock in', 'Clock out', 'Break minutes', 'Worked hours', 'Event', 'Volunteer', 'Auto-closed'] as const;

/** One CSV row per entry, keyed by the header names `exportToCSV` reads. Open entries leave clock-out blank. */
export function entriesToCsvRows(entries: TimeEntry[], tz: string): Array<Record<string, string | number>> {
  return entries.map((e) => ({
    Name: csvSafe(e.userName ?? ''),
    Date: formatInstant(e.clockInAt, tz).slice(0, 10),
    'Clock in': formatInstant(e.clockInAt, tz),
    'Clock out': formatInstant(e.clockOutAt, tz),
    'Break minutes': e.breakMinutes,
    'Worked hours': Math.round((e.workedMinutes / 60) * 100) / 100,
    Event: csvSafe(e.eventLabel ?? ''),
    Volunteer: e.isVolunteer ? 'yes' : 'no',
    'Auto-closed': e.autoClosed ? 'yes' : 'no',
  }));
}

export interface EventHours {
  event: string;
  minutes: number;
  volunteerMinutes: number;
}

/** Hours per event label (blank label = "No event"), volunteers counted separately. */
export function hoursByEvent(entries: TimeEntry[]): EventHours[] {
  const map = new Map<string, EventHours>();
  for (const e of entries) {
    const key = e.eventLabel ?? 'No event';
    const row = map.get(key) ?? { event: key, minutes: 0, volunteerMinutes: 0 };
    map.set(key, {
      ...row,
      minutes: row.minutes + e.workedMinutes,
      volunteerMinutes: row.volunteerMinutes + (e.isVolunteer ? e.workedMinutes : 0),
    });
  }
  return [...map.values()].sort((a, b) => a.event.localeCompare(b.event));
}

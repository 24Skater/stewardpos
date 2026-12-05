import type { DbRow } from './types';

/**
 * Time clock shapes both adapters share. Instants are epoch milliseconds in the API and in
 * SQLite; Postgres stores TIMESTAMPTZ and hands back a Date, which `toMs` normalises.
 */

export interface TimeBreak {
  id: string;
  startAt: number;
  endAt: number | null;
}

export interface TimeEntry {
  id: string;
  orgId: string;
  userId: string;
  userName: string | null;
  clockInAt: number;
  clockOutAt: number | null;
  registerShiftId: string | null;
  eventLabel: string | null;
  isVolunteer: boolean;
  /** Closed by the system because the punch was forgotten; worth a supervisor's review. */
  autoClosed: boolean;
  breaks: TimeBreak[];
}

export interface NewTimeEntry {
  orgId: string;
  userId: string;
  registerShiftId: string | null;
  eventLabel: string | null;
  isVolunteer: boolean;
  nowMs: number;
}

export interface TimeEntryFilter {
  orgId: string;
  userId?: string;
  /** Entries whose clock-in falls in [fromMs, toMs). */
  fromMs: number;
  toMs: number;
}

export interface TimeEntryEditInput {
  entryId: string;
  clockInAt: number;
  clockOutAt: number | null;
  orgId: string;
  editorId: string | null;
  supervisorId: string | null;
  reason: string;
  before: { clockInAt: number; clockOutAt: number | null };
  nowMs: number;
}

export function toMs(value: unknown): number {
  return value instanceof Date ? value.getTime() : Number(value);
}

const toMsOrNull = (value: unknown): number | null => (value == null ? null : toMs(value));

export function timeBreakFromRow(row: DbRow): TimeBreak {
  return { id: String(row.id), startAt: toMs(row.start_at), endAt: toMsOrNull(row.end_at) };
}

export function timeEntryFromRow(row: DbRow, breaks: DbRow[] = []): TimeEntry {
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    userId: String(row.user_id),
    userName: row.user_name == null ? null : String(row.user_name),
    clockInAt: toMs(row.clock_in_at),
    clockOutAt: toMsOrNull(row.clock_out_at),
    registerShiftId: row.register_shift_id == null ? null : String(row.register_shift_id),
    eventLabel: row.event_label == null ? null : String(row.event_label),
    isVolunteer: row.is_volunteer === true || row.is_volunteer === 1,
    autoClosed: row.auto_closed === true || row.auto_closed === 1,
    breaks: breaks.map(timeBreakFromRow),
  };
}

/** Attaches each break row to its entry; `breakRows` need not be ordered. */
export function entriesWithBreaks(entryRows: DbRow[], breakRows: DbRow[]): TimeEntry[] {
  const byEntry = new Map<string, DbRow[]>();
  for (const b of breakRows) {
    const list = byEntry.get(String(b.entry_id)) ?? [];
    list.push(b);
    byEntry.set(String(b.entry_id), list);
  }
  return entryRows.map((row) => timeEntryFromRow(row, byEntry.get(String(row.id)) ?? []));
}

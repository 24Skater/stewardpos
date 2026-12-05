import bcrypt from 'bcryptjs';
import { currentOrgId } from './orgContext';
import { z } from 'zod';
import db from './database';
import { audit, isSyntheticPrincipal } from './audit';
import { dummyPinCompare, verifyPin } from './pins';
import { getOpenShift } from './registerShifts';
import { requestOverride, consumeOverride, describeOverrideFailure } from './registerOverrides';
import { enqueueEvent } from './outbox';
import { isFeatureOn, type FeatureSettings } from './features';
import { addDays } from './invoices';
import { hasPermission } from '../api/middleware/authorize';
import { type AuthRequest } from '../api/middleware/auth';
import { resolveCallerRegister } from '../api/middleware/registerContext';
import { PIN_INVALID, PIN_LOCKED } from '../api/middleware/registerErrorCodes';
import type { TimeEntry } from '../adapters/db/timeClock';
import {
  AuthenticationError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../utils/errors';

/**
 * Time clock. Staff clock in and out with their PIN at a paired register; managers review and
 * correct hours. Instants are stored in UTC; "which day or week" is decided here, in the store's
 * timezone (settings.timezone), never in the database.
 */

/** How often the server closes forgotten punches. */
export const TIME_CLOCK_SWEEP_MS = 15 * 60 * 1000;
const DEFAULT_MAX_SHIFT_HOURS = 16;
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

/** Store settings (`settings.config`): weekly overtime threshold (null = off) and the forgotten-punch cutoff. */
export const timeClockConfigSchema = z.object({
  overtimeHoursPerWeek: z.number().positive().max(168).nullable().optional(),
  timeClockMaxShiftHours: z.number().int().min(1).max(48).optional(),
});

interface TimeClockSettings extends FeatureSettings {
  timezone?: string;
  config?: { overtimeHoursPerWeek?: number | null; timeClockMaxShiftHours?: number } | null;
}

export interface TimeClockContext {
  tz: string;
  overtimeHoursPerWeek: number | null;
  maxShiftMs: number;
}

function validTimezone(tz: string | undefined): string {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz || 'UTC' });
    return tz || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** The settings the time clock runs on; refuses when the feature is off. */
export async function loadContext(): Promise<TimeClockContext> {
  const settings = (await db.getAdapter().getSettings()) as TimeClockSettings | null;
  if (!isFeatureOn(settings, 'timeClock')) throw new ValidationError('The time clock is not enabled');
  return contextFrom(settings);
}

function contextFrom(settings: TimeClockSettings | null): TimeClockContext {
  return {
    tz: validTimezone(settings?.timezone),
    overtimeHoursPerWeek: settings?.config?.overtimeHoursPerWeek ?? null,
    maxShiftMs: (settings?.config?.timeClockMaxShiftHours ?? DEFAULT_MAX_SHIFT_HOURS) * HOUR_MS,
  };
}

// ----- Store-timezone helpers -----

/** `YYYY-MM-DD` of an instant in `tz`. */
export function localDate(ms: number, tz: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}

function offsetMs(tz: string, utcMs: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(utcMs));
  const n = (type: string): number => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second')) - Math.floor(utcMs / 1000) * 1000;
}

/** The UTC instant at which `date` (`YYYY-MM-DD`) begins in `tz`; two passes so a DST change in the day is honoured. */
export function startOfLocalDay(date: string, tz: string): number {
  const [y, m, d] = date.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d);
  return guess - offsetMs(tz, guess - offsetMs(tz, guess));
}

/** Monday of the week containing `date`. Weeks start on Monday (shortcut: not configurable, add a setting if a store needs Sunday). */
export function weekStart(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return addDays(date, -((dow + 6) % 7));
}

// ----- Hours maths -----

export function workedMs(entry: TimeEntry, nowMs: number): number {
  const end = entry.clockOutAt ?? nowMs;
  const onBreak = entry.breaks.reduce((sum, b) => sum + Math.max(0, (b.endAt ?? end) - b.startAt), 0);
  return Math.max(0, end - entry.clockInAt - onBreak);
}

export interface WeekHours {
  weekStart: string;
  minutes: number;
  overtimeMinutes: number;
}

export interface PersonHours {
  userId: string;
  userName: string | null;
  minutes: number;
  overtimeMinutes: number;
  /** True when any week went past the overtime threshold. */
  overtime: boolean;
  weeks: WeekHours[];
}

/**
 * Hours per person per Monday-start store week. An entry belongs to the week it clocked in during
 * (shortcut: a shift spanning midnight Sunday is not split, split it if payroll needs that).
 * `overtimeHoursPerWeek` null turns the flag off.
 */
export function summarize(entries: TimeEntry[], tz: string, overtimeHoursPerWeek: number | null, nowMs: number): PersonHours[] {
  const people = new Map<string, { userName: string | null; weeks: Map<string, number> }>();
  for (const entry of entries) {
    const person = people.get(entry.userId) ?? { userName: entry.userName, weeks: new Map<string, number>() };
    const week = weekStart(localDate(entry.clockInAt, tz));
    person.weeks.set(week, (person.weeks.get(week) ?? 0) + workedMs(entry, nowMs));
    people.set(entry.userId, person);
  }
  const limit = overtimeHoursPerWeek == null ? null : overtimeHoursPerWeek * HOUR_MS;
  return [...people.entries()]
    .map(([userId, p]) => {
      const weeks = [...p.weeks.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([start, ms]) => ({
          weekStart: start,
          minutes: Math.round(ms / MINUTE_MS),
          overtimeMinutes: limit == null ? 0 : Math.round(Math.max(0, ms - limit) / MINUTE_MS),
        }));
      const overtimeMinutes = weeks.reduce((s, w) => s + w.overtimeMinutes, 0);
      return {
        userId,
        userName: p.userName,
        minutes: weeks.reduce((s, w) => s + w.minutes, 0),
        overtimeMinutes,
        overtime: overtimeMinutes > 0,
        weeks,
      };
    })
    .sort((a, b) => (a.userName ?? '').localeCompare(b.userName ?? ''));
}

// ----- Punching -----

export type PunchAction = 'clock_in' | 'clock_out' | 'break_start' | 'break_end';

export interface PunchInput {
  register: Record<string, unknown>;
  action: PunchAction;
  pin: string;
  eventLabel?: string | null;
  isVolunteer?: boolean;
}

/** Whose PIN is this? Same scan as signing on to a till (`registerShifts.startShift`), with the same lockout. */
async function identify(orgId: string, pin: string): Promise<Record<string, unknown>> {
  const adapter = db.getAdapter();
  let matchedId: string | null = null;
  for (const candidate of await adapter.getActiveUsersWithPin(orgId)) {
    if (typeof candidate.pinHash === 'string' && (await bcrypt.compare(pin, candidate.pinHash))) matchedId = String(candidate.id);
  }
  if (!matchedId) {
    await dummyPinCompare(pin);
    throw new AuthenticationError('That PIN was not recognized', PIN_INVALID);
  }
  const verified = await verifyPin(adapter, matchedId, pin);
  if (verified === 'locked') {
    throw new AuthenticationError('This PIN is locked after too many failed attempts. Try again later.', PIN_LOCKED);
  }
  if (verified === 'no_pin' || verified === 'bad_pin') throw new AuthenticationError('That PIN was not recognized', PIN_INVALID);
  return verified.user as Record<string, unknown>;
}

const notClockedIn = () => new ConflictError('You are not clocked in', 'NOT_CLOCKED_IN');

function eventPayload(entry: TimeEntry, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    entryId: entry.id,
    userId: entry.userId,
    userName: entry.userName,
    clockInAt: new Date(entry.clockInAt).toISOString(),
    clockOutAt: entry.clockOutAt == null ? null : new Date(entry.clockOutAt).toISOString(),
    isVolunteer: entry.isVolunteer,
    eventLabel: entry.eventLabel,
    ...extra,
  };
}

export async function punch(req: AuthRequest, input: PunchInput): Promise<{ entry: TimeEntry; userName: string }> {
  const ctx = await loadContext();
  const adapter = db.getAdapter();
  const orgId = String(input.register.orgId);
  const user = await identify(orgId, input.pin);
  const userId = String(user.id);
  const nowMs = Date.now();

  let entry: TimeEntry | null;
  let action: 'create' | 'update' = 'update';

  if (input.action === 'clock_in') {
    // A forgotten punch from an earlier day must not lock the person out of today.
    await closeStale(ctx, nowMs, userId);
    // Linked to the till shift only when it is this person's own; otherwise the entry stands alone.
    const shift = await getOpenShift(adapter, String(input.register.id));
    entry = await adapter.clockInTimeEntry({
      orgId,
      userId,
      registerShiftId: shift && String(shift.userId) === userId ? String(shift.id) : null,
      eventLabel: input.eventLabel ?? null,
      isVolunteer: input.isVolunteer ?? false,
      nowMs,
    });
    if (!entry) throw new ConflictError('You are already clocked in', 'ALREADY_CLOCKED_IN');
    action = 'create';
    await enqueueEvent(adapter, 'timeclock.clocked_in', eventPayload(entry));
  } else {
    const open = await adapter.getOpenTimeEntry(userId);
    if (!open) throw notClockedIn();
    if (input.action === 'clock_out') {
      entry = await adapter.clockOutTimeEntry(open.id, nowMs);
      if (!entry) throw notClockedIn();
      await enqueueEvent(adapter, 'timeclock.clocked_out', eventPayload(entry, { minutes: Math.round(workedMs(entry, nowMs) / MINUTE_MS), autoClosed: false }));
    } else if (input.action === 'break_start') {
      entry = await adapter.startTimeBreak(open.id, orgId, nowMs);
      if (!entry) throw new ConflictError('You are already on a break', 'ALREADY_ON_BREAK');
    } else {
      entry = await adapter.endTimeBreak(open.id, nowMs);
      if (!entry) throw new ConflictError('You are not on a break', 'NOT_ON_BREAK');
    }
  }

  await audit(req, {
    action,
    entity: 'time_entry',
    entityId: entry.id,
    // The register has no session; the PIN says who acted.
    actorUserId: userId,
    after: { punch: input.action, registerId: input.register.id, clockInAt: entry.clockInAt, clockOutAt: entry.clockOutAt },
  });
  return { entry, userName: String(user.name) };
}

/** Closes entries open past the cutoff and announces each as clocked out. Returns how many. */
async function closeStale(ctx: TimeClockContext, nowMs: number, userId?: string): Promise<number> {
  const adapter = db.getAdapter();
  const closed = await adapter.closeStaleTimeEntries(nowMs - ctx.maxShiftMs, ctx.maxShiftMs, userId);
  for (const entry of closed) {
    await enqueueEvent(adapter, 'timeclock.clocked_out', eventPayload(entry, { minutes: Math.round(workedMs(entry, nowMs) / MINUTE_MS), autoClosed: true }));
  }
  return closed.length;
}

/** Background job: close forgotten punches. A store with the feature off is left alone. */
export async function sweepStaleEntries(nowMs: number = Date.now()): Promise<number> {
  const settings = (await db.getAdapter().getSettings()) as TimeClockSettings | null;
  if (!isFeatureOn(settings, 'timeClock')) return 0;
  return closeStale(contextFrom(settings), nowMs);
}

// ----- Reading -----

export interface HoursQuery {
  userId?: string;
  /** `YYYY-MM-DD`, store timezone. Widened to whole weeks. Default: this week. */
  from?: string;
  to?: string;
}

export interface EntryHours extends Omit<TimeEntry, 'orgId'> {
  workedMinutes: number;
  breakMinutes: number;
}

export function toEntryHours(entry: TimeEntry, nowMs: number): EntryHours {
  const { orgId: _orgId, ...rest } = entry;
  const worked = workedMs(entry, nowMs);
  const total = (entry.clockOutAt ?? nowMs) - entry.clockInAt;
  return { ...rest, workedMinutes: Math.round(worked / MINUTE_MS), breakMinutes: Math.round(Math.max(0, total - worked) / MINUTE_MS) };
}

/**
 * Hours for a range. Everyone may read their own; reading anyone else's needs `timeclock:read`.
 * The range is widened to whole Monday-start weeks so a week's overtime is never cut in half.
 */
export async function readHours(req: AuthRequest, query: HoursQuery) {
  const ctx = await loadContext();
  const user = req.user;
  if (!user) throw new ForbiddenError('Authentication required');
  const canSeeAll = hasPermission(user.roles ?? [], 'timeclock', 'read');
  if (!canSeeAll) {
    if (isSyntheticPrincipal(user.id)) throw new ForbiddenError('You do not have permission to read timeclock');
    if (query.userId && query.userId !== user.id) throw new ForbiddenError('You can only see your own hours');
  }
  const nowMs = Date.now();
  const today = localDate(nowMs, ctx.tz);
  const fromWeek = weekStart(query.from ?? today);
  const toWeek = addDays(weekStart(query.to ?? query.from ?? today), 7);
  if (toWeek <= fromWeek) throw new ValidationError('The end date cannot be before the start date');
  const entries = await db.getAdapter().listTimeEntries({
    orgId: currentOrgId(),
    userId: canSeeAll ? query.userId : user.id,
    fromMs: startOfLocalDay(fromWeek, ctx.tz),
    toMs: startOfLocalDay(toWeek, ctx.tz),
  });
  return {
    range: { from: fromWeek, to: addDays(toWeek, -1), timezone: ctx.tz },
    overtimeHoursPerWeek: ctx.overtimeHoursPerWeek,
    entries: entries.map((e) => toEntryHours(e, nowMs)),
    people: summarize(entries, ctx.tz, ctx.overtimeHoursPerWeek, nowMs),
  };
}

// ----- Supervised edits -----

export interface EditInput {
  clockInAt?: number;
  clockOutAt?: number;
  reason: string;
  supervisorPin: string;
}

export async function editEntry(req: AuthRequest, entryId: string, input: EditInput): Promise<EntryHours> {
  await loadContext();
  const adapter = db.getAdapter();
  const orgId = currentOrgId();
  const entry = await adapter.getTimeEntry(entryId);
  if (!entry || entry.orgId !== orgId) throw new NotFoundError('Time entry');

  const nowMs = Date.now();
  const clockInAt = input.clockInAt ?? entry.clockInAt;
  const clockOutAt = input.clockOutAt ?? entry.clockOutAt;
  if (clockInAt === entry.clockInAt && clockOutAt === entry.clockOutAt) throw new ValidationError('Nothing to change');
  if (clockInAt > nowMs || (clockOutAt != null && clockOutAt > nowMs)) throw new ValidationError('A punch cannot be in the future');
  if (clockOutAt != null && clockOutAt <= clockInAt) throw new ValidationError('Clock-out must be after clock-in');
  for (const b of entry.breaks) {
    if (b.startAt < clockInAt || (clockOutAt != null && (b.endAt ?? b.startAt) > clockOutAt)) {
      throw new ConflictError('A break would fall outside the shift', 'BREAK_OUTSIDE_SHIFT');
    }
  }
  if ((await adapter.countOverlappingTimeEntries(entry.userId, clockInAt, clockOutAt, entry.id)) > 0) {
    throw new ConflictError('That would overlap another entry for this person', 'TIME_ENTRY_OVERLAP');
  }

  // Approval is a supervisor's PIN through the same override machinery the till uses; the grant is
  // minted and spent in this one request so the override record is the approval trail.
  const register = await resolveCallerRegister(req);
  const editorId = req.user && !isSyntheticPrincipal(req.user.id) ? req.user.id : null;
  const granted = await requestOverride(adapter, {
    registerId: register.id, action: 'time_edit', pin: input.supervisorPin, requestedByUserId: editorId, reason: input.reason,
  });
  if (granted === 'register_not_found') throw new NotFoundError('Register');
  if (granted === 'bad_pin') throw new AuthenticationError('That PIN was not recognized', PIN_INVALID);
  if (granted === 'locked') throw new AuthenticationError('This PIN is locked after too many failed attempts. Try again later.', PIN_LOCKED);
  const supervisorId = String(granted.approver.id);
  // Nobody approves their own hours.
  if (supervisorId === entry.userId) throw new ForbiddenError('A person cannot approve a change to their own hours');
  const before = { clockInAt: entry.clockInAt, clockOutAt: entry.clockOutAt };
  const spent = await consumeOverride(adapter, {
    token: granted.token, action: 'time_edit', registerId: register.id, entity: 'time_entry', entityId: entry.id,
    beforeValue: JSON.stringify(before), afterValue: JSON.stringify({ clockInAt, clockOutAt }),
  });
  if (typeof spent === 'string') throw new ConflictError(describeOverrideFailure(spent));

  const updated = await adapter.editTimeEntry({
    entryId: entry.id, clockInAt, clockOutAt, orgId, editorId, supervisorId, reason: input.reason, before, nowMs,
  });
  if (!updated) throw new NotFoundError('Time entry');
  await audit(req, {
    action: 'update',
    entity: 'time_entry',
    entityId: entry.id,
    before: { ...before, userId: entry.userId },
    after: { clockInAt, clockOutAt, reason: input.reason, supervisorId },
  });
  return toEntryHours(updated, nowMs);
}

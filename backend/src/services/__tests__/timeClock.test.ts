import { describe, it, expect } from 'vitest';
import { localDate, startOfLocalDay, weekStart, workedMs, summarize, timeClockConfigSchema } from '../timeClock';
import type { TimeEntry } from '../../adapters/db/timeClock';

const HOUR = 3_600_000;

const entry = (over: Partial<TimeEntry> = {}): TimeEntry => ({
  id: 'e', orgId: 'o', userId: 'u1', userName: 'Una', clockInAt: 0, clockOutAt: 0, registerShiftId: null,
  eventLabel: null, isVolunteer: false, autoClosed: false, breaks: [], ...over,
});

describe('store timezone helpers', () => {
  it('finds the local date of an instant on the far side of UTC midnight', () => {
    // 02:30 UTC on 1 March is still the evening of 28 February in New York.
    expect(localDate(Date.UTC(2026, 2, 1, 2, 30), 'America/New_York')).toBe('2026-02-28');
    expect(localDate(Date.UTC(2026, 2, 1, 2, 30), 'UTC')).toBe('2026-03-01');
  });

  it('starts a local day at the right UTC instant, across a DST change', () => {
    expect(startOfLocalDay('2026-01-15', 'America/New_York')).toBe(Date.UTC(2026, 0, 15, 5));
    expect(startOfLocalDay('2026-07-15', 'America/New_York')).toBe(Date.UTC(2026, 6, 15, 4));
    // US clocks went forward on 8 March 2026: that day is 23 hours long.
    expect(startOfLocalDay('2026-03-09', 'America/New_York') - startOfLocalDay('2026-03-08', 'America/New_York')).toBe(23 * HOUR);
    expect(startOfLocalDay('2026-03-08', 'Pacific/Auckland')).toBe(Date.UTC(2026, 2, 7, 11));
  });

  it('starts weeks on Monday', () => {
    expect(weekStart('2026-03-02')).toBe('2026-03-02');
    expect(weekStart('2026-03-08')).toBe('2026-03-02');
    expect(weekStart('2026-03-09')).toBe('2026-03-09');
  });
});

describe('workedMs', () => {
  it('subtracts breaks, counts an open break to the end, and measures an open entry to now', () => {
    const breaks = [{ id: 'b1', startAt: HOUR, endAt: 2 * HOUR }, { id: 'b2', startAt: 3 * HOUR, endAt: null }];
    expect(workedMs(entry({ clockInAt: 0, clockOutAt: 4 * HOUR, breaks }), 0)).toBe(2 * HOUR);
    expect(workedMs(entry({ clockInAt: 0, clockOutAt: null }), 5 * HOUR)).toBe(5 * HOUR);
  });

  it('never goes negative', () => {
    expect(workedMs(entry({ clockInAt: 10, clockOutAt: 5 }), 0)).toBe(0);
  });
});

describe('summarize', () => {
  // Monday 2 March 2026, 09:00 UTC.
  const MON = Date.UTC(2026, 2, 2, 9);
  const shift = (day: number, hours: number, userId = 'u1') =>
    entry({ userId, userName: userId, clockInAt: MON + day * 24 * HOUR, clockOutAt: MON + day * 24 * HOUR + hours * HOUR });

  it('adds hours per Monday-start week and flags only the week that passes the threshold', () => {
    const rows = [shift(0, 9), shift(1, 9), shift(2, 9), shift(7, 4)];
    const [person] = summarize(rows, 'UTC', 20, 0);
    expect(person.weeks).toEqual([
      { weekStart: '2026-03-02', minutes: 27 * 60, overtimeMinutes: 7 * 60 },
      { weekStart: '2026-03-09', minutes: 4 * 60, overtimeMinutes: 0 },
    ]);
    expect(person).toMatchObject({ minutes: 31 * 60, overtimeMinutes: 7 * 60, overtime: true });
  });

  it('exactly at the threshold is not overtime, and null turns the flag off', () => {
    expect(summarize([shift(0, 8)], 'UTC', 8, 0)[0].overtime).toBe(false);
    expect(summarize([shift(0, 80)], 'UTC', null, 0)[0]).toMatchObject({ overtime: false, overtimeMinutes: 0 });
  });

  it('keeps people apart and sorts by name', () => {
    const people = summarize([shift(0, 1, 'zed'), shift(0, 2, 'amy')], 'UTC', null, 0);
    expect(people.map((p) => [p.userName, p.minutes])).toEqual([['amy', 120], ['zed', 60]]);
  });

  it('assigns a late-evening shift to the store-local week, not the UTC one', () => {
    // Sunday 8 March 23:00 in New York is Monday 9 March 03:00 UTC.
    const lateSunday = entry({ clockInAt: Date.UTC(2026, 2, 9, 3), clockOutAt: Date.UTC(2026, 2, 9, 4) });
    expect(summarize([lateSunday], 'America/New_York', null, 0)[0].weeks[0].weekStart).toBe('2026-03-02');
    expect(summarize([lateSunday], 'UTC', null, 0)[0].weeks[0].weekStart).toBe('2026-03-09');
  });
});

describe('timeClockConfigSchema', () => {
  it('accepts null (off), a positive number of hours and a whole-hour cutoff', () => {
    expect(timeClockConfigSchema.safeParse({ overtimeHoursPerWeek: null }).success).toBe(true);
    expect(timeClockConfigSchema.safeParse({ overtimeHoursPerWeek: 40, timeClockMaxShiftHours: 12 }).success).toBe(true);
  });

  it('refuses zero, negatives and a fractional or huge cutoff', () => {
    expect(timeClockConfigSchema.safeParse({ overtimeHoursPerWeek: 0 }).success).toBe(false);
    expect(timeClockConfigSchema.safeParse({ overtimeHoursPerWeek: -5 }).success).toBe(false);
    expect(timeClockConfigSchema.safeParse({ timeClockMaxShiftHours: 1.5 }).success).toBe(false);
    expect(timeClockConfigSchema.safeParse({ timeClockMaxShiftHours: 99 }).success).toBe(false);
  });
});

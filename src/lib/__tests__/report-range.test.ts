import { describe, it, expect } from 'vitest';
import { describeRange, endOfStoreDay, isKnownTimeZone, periodRange, shiftDay, startOfStoreDay, toDateInput } from '../report-range';

/**
 * The period presets.
 *
 * Pure and clock-injected on purpose: the reason this is a module rather than a
 * closure inside each page is that three screens offer "Last 7 Days" and they
 * must all mean the same seven days. A test that could not fix "now" would not
 * be able to say so.
 */
const NOW = Date.parse('2026-08-16T14:30:00.000Z');

describe('periodRange', () => {
  it('makes today a single day, not an instant', () => {
    expect(periodRange('today', NOW)).toEqual({ from: '2026-08-16', to: '2026-08-16' });
  });

  it('counts seven calendar days including today', () => {
    // Not `now - 7 days`: a rolling window would change the figure simply
    // because an hour passed, so the same report run twice in an afternoon
    // would print two answers.
    expect(periodRange('7days', NOW)).toEqual({ from: '2026-08-10', to: '2026-08-16' });
  });

  it('counts thirty calendar days including today', () => {
    expect(periodRange('30days', NOW)).toEqual({ from: '2026-07-18', to: '2026-08-16' });
  });

  it('spans a month boundary correctly', () => {
    expect(periodRange('7days', Date.parse('2026-03-02T09:00:00.000Z'))).toEqual({
      from: '2026-02-24',
      to: '2026-03-02',
    });
  });
});

describe('toDateInput', () => {
  it('is a UTC day when the store has no zone or an unknown one', () => {
    expect(toDateInput(Date.parse('2026-08-16T23:59:00.000Z'))).toBe('2026-08-16');
    expect(toDateInput(Date.parse('2026-08-16T23:59:00.000Z'), 'Not/AZone')).toBe('2026-08-16');
  });

  it('is the store day, whatever the browser zone is', () => {
    // 22:00 in Los Angeles is already the 17th in UTC.
    expect(toDateInput(Date.parse('2026-08-17T05:00:00.000Z'), 'America/Los_Angeles')).toBe('2026-08-16');
    expect(toDateInput(Date.parse('2026-08-16T12:00:00.000Z'), 'Pacific/Tongatapu')).toBe('2026-08-17');
  });
});

describe('presets in a store zone', () => {
  const LA = 'America/Los_Angeles';
  // 22:00 on 16 August in Los Angeles; 05:00 on the 17th in UTC.
  const EVENING = Date.parse('2026-08-17T05:00:00.000Z');

  it('resolve today, 7 days and 30 days as store days', () => {
    expect(periodRange('today', EVENING, LA)).toEqual({ from: '2026-08-16', to: '2026-08-16' });
    expect(periodRange('7days', EVENING, LA)).toEqual({ from: '2026-08-10', to: '2026-08-16' });
    expect(periodRange('30days', EVENING, LA)).toEqual({ from: '2026-07-18', to: '2026-08-16' });
  });

  it('differ from the UTC presets only by the day the store is on', () => {
    expect(periodRange('today', EVENING)).toEqual({ from: '2026-08-17', to: '2026-08-17' });
  });

  it('count calendar days across a clock change', () => {
    const afterSpringForward = Date.parse('2026-03-09T20:00:00.000Z');

    expect(periodRange('7days', afterSpringForward, LA)).toEqual({ from: '2026-03-03', to: '2026-03-09' });
  });

  it('count a Tonga (UTC+13) morning on the following UTC date', () => {
    expect(periodRange('today', Date.parse('2026-08-16T12:00:00.000Z'), 'Pacific/Tongatapu')).toEqual({
      from: '2026-08-17',
      to: '2026-08-17',
    });
  });
});

describe('startOfStoreDay and endOfStoreDay', () => {
  const LA = 'America/Los_Angeles';

  it('bound a Los Angeles day, 23 hours on spring-forward and 25 on fall-back', () => {
    const hours = (day: string) => (endOfStoreDay(day, LA) + 1 - startOfStoreDay(day, LA)) / 3_600_000;

    expect(hours('2026-08-01')).toBe(24);
    expect(hours('2026-03-08')).toBe(23);
    expect(hours('2026-11-01')).toBe(25);
    expect(startOfStoreDay('2026-08-01', LA)).toBe(Date.parse('2026-08-01T07:00:00.000Z'));
  });

  it('agree with the server for a UTC+13 zone and fall back to UTC for a bad zone', () => {
    expect(startOfStoreDay('2026-08-01', 'Pacific/Tongatapu')).toBe(Date.parse('2026-07-31T11:00:00.000Z'));
    expect(startOfStoreDay('2026-08-01', 'Not/AZone')).toBe(Date.parse('2026-08-01T00:00:00.000Z'));
    expect(startOfStoreDay('2026-08-01')).toBe(Date.parse('2026-08-01T00:00:00.000Z'));
  });
});

describe('shiftDay', () => {
  it('moves whole calendar days across month and year ends', () => {
    expect(shiftDay('2026-03-01', -1)).toBe('2026-02-28');
    expect(shiftDay('2026-12-31', 1)).toBe('2027-01-01');
  });
});

describe('describeRange', () => {
  it('states a single day once', () => {
    expect(describeRange({ from: '2026-08-16', to: '2026-08-16' })).toBe('2026-08-16');
  });

  it('states a span', () => {
    expect(describeRange({ from: '2026-08-01', to: '2026-08-16' })).toBe('2026-08-01 to 2026-08-16');
  });

  it('says so when there are no bounds', () => {
    expect(describeRange({})).toBe('All time');
  });
});

describe('an unknown store time zone', () => {
  it('is reported as unknown; a blank zone means UTC and is fine', () => {
    expect(isKnownTimeZone('America/Los_Angeles')).toBe(true);
    expect(isKnownTimeZone(undefined)).toBe(true);
    expect(isKnownTimeZone('Not/A_Zone')).toBe(false);
  });

  it('counts days in UTC', () => {
    const lateUtc = Date.parse('2026-12-05T23:30:00.000Z');
    expect(toDateInput(lateUtc, 'Not/A_Zone')).toBe('2026-12-05');
    expect(toDateInput(Number.NaN)).toBe('');
    expect(startOfStoreDay('2026-12-05', 'Not/A_Zone')).toBe(Date.parse('2026-12-05T00:00:00.000Z'));
  });
});

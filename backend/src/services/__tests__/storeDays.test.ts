import { describe, it, expect, vi } from 'vitest';
import { bucketOrdersByLocalDay } from '../../adapters/db/timezoneBucketing';

vi.mock('../database', () => ({ default: { getAdapter: () => ({}) } }));

const { dayRangeMs, startOfDayInZone } = await import('../invoices');

const HOUR = 60 * 60 * 1000;
const LA = 'America/Los_Angeles';

describe('dayRangeMs', () => {
  it('is local midnight to the last millisecond before the next local midnight', () => {
    const range = dayRangeMs('2026-08-01', '2026-08-01', LA);

    expect(range.from).toBe(Date.parse('2026-08-01T07:00:00.000Z'));
    expect(range.to).toBe(Date.parse('2026-08-02T06:59:59.999Z'));
  });

  it('makes the spring-forward day in Los Angeles 23 hours long', () => {
    const range = dayRangeMs('2026-03-08', '2026-03-08', LA);

    expect(range.from).toBe(Date.parse('2026-03-08T08:00:00.000Z'));
    expect(range.to - range.from + 1).toBe(23 * HOUR);
  });

  it('makes the fall-back day in Los Angeles 25 hours long', () => {
    const range = dayRangeMs('2026-11-01', '2026-11-01', LA);

    expect(range.from).toBe(Date.parse('2026-11-01T07:00:00.000Z'));
    expect(range.to - range.from + 1).toBe(25 * HOUR);
  });

  it('spans several days across a clock change without a gap or overlap', () => {
    const first = dayRangeMs('2026-03-07', '2026-03-07', LA);
    const second = dayRangeMs('2026-03-08', '2026-03-08', LA);
    const whole = dayRangeMs('2026-03-07', '2026-03-08', LA);

    expect(second.from).toBe(first.to + 1);
    expect(whole).toEqual({ from: first.from, to: second.to });
  });

  it('handles a zone ahead of UTC by more than 12 hours', () => {
    // Tonga is UTC+13 all year: its 1 August starts at 11:00 UTC on 31 July.
    const range = dayRangeMs('2026-08-01', '2026-08-01', 'Pacific/Tongatapu');

    expect(range.from).toBe(Date.parse('2026-07-31T11:00:00.000Z'));
    expect(range.to).toBe(Date.parse('2026-08-01T10:59:59.999Z'));
  });

  it('falls back to UTC for an invalid, blank or missing zone', () => {
    const utc = { from: Date.parse('2026-08-01T00:00:00.000Z'), to: Date.parse('2026-08-01T23:59:59.999Z') };

    expect(dayRangeMs('2026-08-01', '2026-08-01', 'Not/AZone')).toEqual(utc);
    expect(dayRangeMs('2026-08-01', '2026-08-01', '')).toEqual(utc);
    expect(dayRangeMs('2026-08-01', '2026-08-01')).toEqual(utc);
    expect(startOfDayInZone('2026-08-01', 'Not/AZone')).toBe(utc.from);
  });
});

describe('bucketOrdersByLocalDay', () => {
  const sale = (iso: string, cents: number) => ({ createdAt: Date.parse(iso), grossCents: cents, netCents: cents });

  it('counts a 22:00 Los Angeles sale on its own day, not the next UTC day', () => {
    const days = bucketOrdersByLocalDay([sale('2026-08-02T05:00:00.000Z', 1000), sale('2026-08-02T08:00:00.000Z', 500)], LA);

    expect(days).toEqual([
      { date: '2026-08-01', orderCount: 1, gross: 10, net: 10 },
      { date: '2026-08-02', orderCount: 1, gross: 5, net: 5 },
    ]);
  });

  it('splits the sales either side of a daylight-saving midnight', () => {
    const days = bucketOrdersByLocalDay(
      [sale('2026-03-08T07:59:59.999Z', 100), sale('2026-03-08T08:00:00.000Z', 200), sale('2026-03-09T06:59:59.999Z', 400)],
      LA
    );

    expect(days.map((d) => [d.date, d.orderCount])).toEqual([['2026-03-07', 1], ['2026-03-08', 2]]);
  });

  it('puts a UTC+13 morning sale on the following UTC date, and a bad zone on UTC', () => {
    const orders = [sale('2026-07-31T12:00:00.000Z', 100)];

    expect(bucketOrdersByLocalDay(orders, 'Pacific/Tongatapu')[0].date).toBe('2026-08-01');
    expect(bucketOrdersByLocalDay(orders, 'Not/AZone')[0].date).toBe('2026-07-31');
    expect(bucketOrdersByLocalDay(orders)[0].date).toBe('2026-07-31');
  });

  it('returns nothing for no orders', () => {
    expect(bucketOrdersByLocalDay([], LA)).toEqual([]);
  });
});

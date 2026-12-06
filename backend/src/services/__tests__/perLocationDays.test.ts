import { describe, it, expect, vi, beforeEach } from 'vitest';
import { bucketOrdersByLocalDay, effectiveZone, isKnownZone } from '../../adapters/db/timezoneBucketing';
import { boundsForZone, paddedBounds, zoneRangeSql, sqliteTs, postgresTs } from '../../adapters/db/localDayRange';

/**
 * T-78: the one resolver (`effectiveZone`), the range a request resolves to when locations have their
 * own zones, and the agreement between report days and journal days when every zone matches.
 */
const getSettings = vi.fn();
const listLocationTimezones = vi.fn();

vi.mock('../database', () => ({
  default: { getAdapter: () => ({ getSettings, listLocationTimezones }) },
}));

const reports = await import('../reports');
const { dateInZone } = await import('../invoices');

beforeEach(() => {
  vi.clearAllMocks();
  getSettings.mockResolvedValue({ timezone: 'America/Los_Angeles' });
  listLocationTimezones.mockResolvedValue([]);
});

describe('effectiveZone', () => {
  it('uses the location zone when it has one', () => {
    expect(effectiveZone('America/New_York', 'America/Los_Angeles')).toBe('America/New_York');
  });

  it('inherits the store zone when the location has none', () => {
    expect(effectiveZone(null, 'America/Los_Angeles')).toBe('America/Los_Angeles');
    expect(effectiveZone(undefined, 'America/Los_Angeles')).toBe('America/Los_Angeles');
    expect(effectiveZone('', 'America/Los_Angeles')).toBe('America/Los_Angeles');
  });

  it('is the store zone when there is no location at all', () => {
    expect(effectiveZone(undefined, 'Pacific/Auckland')).toBe('Pacific/Auckland');
  });

  it('treats an unknown location zone as unset, and an unknown store zone as UTC', () => {
    expect(effectiveZone('Not/AZone', 'America/Los_Angeles')).toBe('America/Los_Angeles');
    expect(effectiveZone(null, 'Not/AZone')).toBe('UTC');
    expect(effectiveZone(null, undefined)).toBe('UTC');
    expect(isKnownZone('Not/AZone')).toBe(false);
  });
});

describe('bucketOrdersByLocalDay across zones', () => {
  const sale = (iso: string, timezone: string | null) => ({ createdAt: Date.parse(iso), grossCents: 1000, netCents: 900, timezone });

  it('counts a 23:30 sale in each zone on its own day, and adds same-date days together', () => {
    const days = bucketOrdersByLocalDay(
      [sale('2026-12-06T04:30:00.000Z', 'America/New_York'), sale('2026-12-06T07:30:00.000Z', null), sale('2026-12-06T07:30:00.000Z', 'America/Los_Angeles')],
      'America/Los_Angeles'
    );

    expect(days).toEqual([{ date: '2026-12-05', orderCount: 3, gross: 30, net: 27 }]);
  });

  it('agrees with the journal day (dateInZone) when every zone matches the store zone', () => {
    const store = 'America/Los_Angeles';
    const instants = ['2026-03-08T09:59:59.999Z', '2026-03-08T10:00:00.000Z', '2026-11-01T07:30:00.000Z', '2026-12-06T07:59:59.999Z', '2026-12-06T08:00:00.000Z'];

    for (const iso of instants) {
      const [day] = bucketOrdersByLocalDay([sale(iso, null)], store);
      expect(day.date).toBe(dateInZone(Date.parse(iso), store));
      const [explicit] = bucketOrdersByLocalDay([sale(iso, store)], store);
      expect(explicit.date).toBe(day.date);
    }
  });
});

describe('parseRange with location zones', () => {
  const NOW = Date.parse('2026-12-06T09:30:00.000Z');

  it('carries no zones when every location inherits or matches the store zone', async () => {
    listLocationTimezones.mockResolvedValue(['America/Los_Angeles']);

    expect(await reports.parseRange({ from: '2026-12-05', to: '2026-12-05' }, NOW)).toEqual({
      from: Date.parse('2026-12-05T08:00:00.000Z'),
      to: Date.parse('2026-12-06T07:59:59.999Z'),
    });
  });

  it('adds each other location zone with its own bounds for the same days', async () => {
    listLocationTimezones.mockResolvedValue(['America/New_York', 'Not/AZone', 'America/Los_Angeles', 'America/New_York']);

    const range = await reports.parseRange({ from: '2026-12-05', to: '2026-12-05' }, NOW);

    expect(range.zones).toEqual([
      { timezone: 'America/New_York', from: Date.parse('2026-12-05T05:00:00.000Z'), to: Date.parse('2026-12-06T04:59:59.999Z') },
    ]);
  });

  it('leaves an instant bound as it is in every zone, and adds no zones for two instants', async () => {
    listLocationTimezones.mockResolvedValue(['America/New_York']);
    const instant = Date.parse('2026-12-06T00:00:00.000Z');

    const mixed = await reports.parseRange({ from: '2026-12-05', to: String(instant) }, NOW);
    expect(mixed.zones?.[0]).toMatchObject({ from: Date.parse('2026-12-05T05:00:00.000Z'), to: instant });

    expect(await reports.parseRange({ from: '1000', to: '2000' }, NOW)).toEqual({ from: 1000, to: 2000 });
  });

  it('caps the span at 366 local dates whatever the zone', async () => {
    listLocationTimezones.mockResolvedValue(['Pacific/Kiritimati']);

    await expect(reports.parseRange({ from: '2026-01-01', to: '2026-12-31' }, NOW)).resolves.toBeDefined();
    await expect(reports.parseRange({ from: '2025-01-01', to: '2026-01-02' }, NOW)).rejects.toThrow('at most 366 days');
    await expect(reports.parseRange({ from: '2025-01-01', to: '2026-01-01' }, NOW)).resolves.toBeDefined();
  });
});

describe('parseRange period=today', () => {
  // 2026-12-06T05:30Z: 21:30 on 5 December in Los Angeles, 00:30 on 6 December in New York.
  const NOW = Date.parse('2026-12-06T05:30:00.000Z');
  const inRange = (range: Awaited<ReturnType<typeof reports.parseRange>>, iso: string, zone?: string) => {
    const t = Date.parse(iso);
    const b = range.zones?.find((z) => z.timezone === zone) ?? range;
    return t >= b.from && t <= b.to;
  };

  it("uses each location's own today: New York is already on 6 December, Los Angeles is not", async () => {
    listLocationTimezones.mockResolvedValue(['America/New_York']);

    const range = await reports.parseRange({ period: 'today' }, NOW);

    expect(inRange(range, '2026-12-06T05:30:00.000Z', 'America/New_York')).toBe(true); // 00:30 Dec 6 in New York
    expect(inRange(range, '2026-12-06T04:00:00.000Z', 'America/New_York')).toBe(false); // 23:00 Dec 5 in New York
    expect(inRange(range, '2026-12-06T06:00:00.000Z')).toBe(true); // 22:00 Dec 5 in Los Angeles
    expect(inRange(range, '2026-12-05T07:59:00.000Z')).toBe(false); // 23:59 Dec 4 in Los Angeles
  });

  it('is the store day alone when no location has its own zone, and ignores from and to', async () => {
    const range = await reports.parseRange({ period: 'today', from: '2020-01-01', to: '2020-01-02' }, NOW);

    expect(range).toEqual({ from: Date.parse('2026-12-05T08:00:00.000Z'), to: Date.parse('2026-12-06T07:59:59.999Z') });
  });
});

describe('range SQL', () => {
  const range = {
    from: 1000,
    to: 2000,
    zones: [{ timezone: "America/New_York", from: 500, to: 1500 }],
  };

  it('pads the index bounds by a day only when zones apply', () => {
    expect(paddedBounds({ from: 1000, to: 2000 })).toEqual([1000, 2000]);
    expect(paddedBounds(range)).toEqual([1000 - 86_400_000, 2000 + 86_400_000]);
  });

  it('adds nothing for a single-zone range', () => {
    expect(zoneRangeSql({ from: 1, to: 2 }, 'o.created_at', 'o.register_id', sqliteTs)).toBe('');
  });

  it('writes one branch per zone and one for the store zone, in the dialect timestamp type', () => {
    const sqlite = zoneRangeSql(range, 'o.created_at', 'o.register_id', sqliteTs);
    expect(sqlite).toContain("zl.timezone IN ('America/New_York')");
    expect(sqlite).toContain('o.created_at >= 500 AND o.created_at <= 1500');
    expect(sqlite).toContain('o.register_id IS NULL OR NOT');
    expect(sqlite).toContain('o.created_at >= 1000 AND o.created_at <= 2000');

    expect(zoneRangeSql(range, 'created_at', 'register_id', postgresTs)).toContain('created_at >= to_timestamp(500 / 1000.0)');
  });

  it('escapes quotes in a zone name', () => {
    expect(zoneRangeSql({ ...range, zones: [{ timezone: "A'B", from: 1, to: 2 }] }, 'c', 'r', sqliteTs)).toContain("'A''B'");
  });

  it('picks the zone bounds for a zone, else the store bounds', () => {
    expect(boundsForZone(range, 'America/New_York')).toMatchObject({ from: 500, to: 1500 });
    expect(boundsForZone(range, 'America/Los_Angeles')).toMatchObject({ from: 1000, to: 2000 });
  });
});

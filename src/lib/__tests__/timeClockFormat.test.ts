import { afterEach, describe, expect, it, vi } from 'vitest';
import { exportToCSV } from '../export-core';
import {
  CSV_HEADERS,
  csvSafe,
  entriesToCsvRows,
  formatHours,
  formatInstant,
  fromZonedInput,
  hoursByEvent,
  toZonedInput,
} from '../timeClockFormat';
import type { TimeEntry } from '../api';

const TZ = 'America/Chicago';

function entry(over: Partial<TimeEntry>): TimeEntry {
  return {
    id: 'e1',
    userId: 'u1',
    userName: 'Alex',
    clockInAt: '2026-03-02T15:00:00.000Z',
    clockOutAt: '2026-03-02T23:30:00.000Z',
    registerShiftId: null,
    eventLabel: null,
    isVolunteer: false,
    autoClosed: false,
    breaks: [],
    workedMinutes: 480,
    breakMinutes: 30,
    ...over,
  };
}

afterEach(() => vi.restoreAllMocks());

describe('timeClockFormat', () => {
  it('shows instants in the store timezone and round-trips them', () => {
    expect(formatInstant('2026-03-02T15:00:00.000Z', TZ)).toBe('2026-03-02 09:00');
    expect(formatInstant(null, TZ)).toBe('');
    expect(toZonedInput('2026-03-02T15:00:00.000Z', TZ)).toBe('2026-03-02T09:00');
    expect(fromZonedInput('2026-03-02T09:00', TZ)).toBe('2026-03-02T15:00:00.000Z');
  });

  it('honours daylight saving when reading a wall-clock time', () => {
    // Chicago is UTC-5 after the 8 March 2026 change.
    expect(fromZonedInput('2026-03-09T09:00', TZ)).toBe('2026-03-09T14:00:00.000Z');
  });

  it('formats minutes as hours', () => {
    expect(formatHours(125)).toBe('2h 05m');
  });

  it('neutralises spreadsheet formulas', () => {
    for (const bad of ['=SUM(A1)', '+1', '-1', '@x', '\tx', '\rx']) expect(csvSafe(bad)).toBe(`'${bad}`);
    expect(csvSafe('Alex')).toBe('Alex');
  });

  it('builds one row per entry with the documented header', () => {
    const rows = entriesToCsvRows(
      [entry({ userName: '=cmd', eventLabel: 'Sunday', isVolunteer: true }), entry({ id: 'e2', clockOutAt: null, autoClosed: true })],
      TZ
    );

    expect(Object.keys(rows[0])).toEqual([...CSV_HEADERS]);
    expect(rows[0]).toMatchObject({
      Name: "'=cmd",
      Date: '2026-03-02',
      'Clock in': '2026-03-02 09:00',
      'Clock out': '2026-03-02 17:30',
      'Break minutes': 30,
      'Worked hours': 8,
      Event: 'Sunday',
      Volunteer: 'yes',
      'Auto-closed': 'no',
    });
    expect(rows[1]).toMatchObject({ 'Clock out': '', 'Auto-closed': 'yes', Volunteer: 'no' });
  });

  it('writes a CSV file with the header line first', async () => {
    let blob: Blob | undefined;
    URL.createObjectURL = (b: Blob | MediaSource) => {
      blob = b as Blob;
      return 'blob:x';
    };
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    expect(exportToCSV(entriesToCsvRows([entry({})], TZ), 't.csv')).toBe(true);

    const lines = (await blob!.text()).split('\n');
    expect(lines[0]).toBe(CSV_HEADERS.join(','));
    expect(lines[1]).toBe('Alex,2026-03-02,2026-03-02 09:00,2026-03-02 17:30,30,8,,no,no');
  });

  it('totals hours per event, volunteers separately', () => {
    const rows = hoursByEvent([
      entry({ eventLabel: 'Sunday', workedMinutes: 60 }),
      entry({ eventLabel: 'Sunday', workedMinutes: 30, isVolunteer: true }),
      entry({ eventLabel: null, workedMinutes: 10 }),
    ]);

    expect(rows).toEqual([
      { event: 'No event', minutes: 10, volunteerMinutes: 0 },
      { event: 'Sunday', minutes: 90, volunteerMinutes: 30 },
    ]);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { timeZoneOptions } from '../time-zones';

describe('timeZoneOptions', () => {
  afterEach(() => vi.restoreAllMocks());

  it('lists the runtime zones with UTC, sorted and without duplicates', () => {
    const zones = timeZoneOptions();

    expect(zones).toContain('America/New_York');
    expect(zones).toContain('UTC');
    expect(new Set(zones).size).toBe(zones.length);
    expect([...zones].sort()).toEqual(zones);
  });

  it('always includes a zone that is already chosen, and ignores blanks', () => {
    expect(timeZoneOptions('Mars/Olympus', null, undefined, '')).toContain('Mars/Olympus');
  });

  it('falls back to UTC and the chosen zones when the runtime cannot list zones', () => {
    vi.spyOn(Intl as unknown as { supportedValuesOf: (key: string) => string[] }, 'supportedValuesOf').mockImplementation(() => {
      throw new RangeError('unsupported');
    });

    expect(timeZoneOptions('Europe/London')).toEqual(['Europe/London', 'UTC']);
  });
});

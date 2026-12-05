import { describe, it, expect } from 'vitest';
import { tipDollarsFor } from '../tips';

describe('tipDollarsFor', () => {
  it('is 0 without a tip', () => {
    expect(tipDollarsFor(null, 20)).toBe(0);
  });

  it('takes a preset percentage of the base, half-up in cents', () => {
    expect(tipDollarsFor({ presetBps: 1800 }, 20)).toBe(3.6);
    expect(tipDollarsFor({ presetBps: 1500 }, 0.1)).toBe(0.02);
  });

  it('passes a custom amount through', () => {
    expect(tipDollarsFor({ amountCents: 275 }, 20)).toBe(2.75);
  });
});

import { describe, it, expect } from 'vitest';
import { resolveTipCents, tipRequestSchema, tipConfigSchema } from '../tips';
import { ValidationError } from '../../utils/errors';

const on = { features: { tips: true } };

describe('resolveTipCents', () => {
  it('is 0 when no tip is asked for, even with the feature off', () => {
    expect(resolveTipCents(undefined, 1000, null)).toBe(0);
  });

  it('rejects a tip when the feature is off', () => {
    expect(() => resolveTipCents({ amountCents: 100 }, 1000, {})).toThrow(ValidationError);
  });

  it('computes a default preset from the base, half-up', () => {
    expect(resolveTipCents({ presetBps: 1800 }, 1000, on)).toBe(180);
    // 15% of $0.03 = 0.45 cents rounds down; 15% of $0.04 = 0.6 rounds up.
    expect(resolveTipCents({ presetBps: 1500 }, 3, on)).toBe(0);
    expect(resolveTipCents({ presetBps: 1500 }, 4, on)).toBe(1);
    expect(resolveTipCents({ presetBps: 1500 }, 10, on)).toBe(2);
  });

  it('only accepts configured presets', () => {
    const cfg = { ...on, config: { tipPresetsBps: [1000] } };
    expect(resolveTipCents({ presetBps: 1000 }, 500, cfg)).toBe(50);
    expect(() => resolveTipCents({ presetBps: 1500 }, 500, cfg)).toThrow('not offered');
  });

  it('takes a custom amount unless custom tips are disabled', () => {
    expect(resolveTipCents({ amountCents: 275 }, 1000, on)).toBe(275);
    expect(() =>
      resolveTipCents({ amountCents: 275 }, 1000, { ...on, config: { tipAllowCustom: false } })
    ).toThrow('Custom tip');
  });

  it('treats a negative base as zero for presets', () => {
    expect(resolveTipCents({ presetBps: 2000 }, -50, on)).toBe(0);
  });
});

describe('tip schemas', () => {
  it('accepts a preset or an amount, never both or a negative', () => {
    expect(tipRequestSchema.safeParse({ presetBps: 1500 }).success).toBe(true);
    expect(tipRequestSchema.safeParse({ amountCents: 0 }).success).toBe(true);
    expect(tipRequestSchema.safeParse({ presetBps: 1500, amountCents: 5 }).success).toBe(false);
    expect(tipRequestSchema.safeParse({ amountCents: -1 }).success).toBe(false);
    expect(tipRequestSchema.safeParse({ amountCents: 1.5 }).success).toBe(false);
    expect(tipRequestSchema.safeParse({ amountCents: 1_000_001 }).success).toBe(false);
    expect(tipRequestSchema.safeParse({ presetBps: 10_001 }).success).toBe(false);
  });

  it('validates the stored config', () => {
    expect(tipConfigSchema.safeParse({ tipPresetsBps: [1500], tipAllowCustom: true }).success).toBe(true);
    expect(tipConfigSchema.safeParse({ tipPresetsBps: [-1] }).success).toBe(false);
    expect(tipConfigSchema.safeParse({ tipAllowCustom: 'yes' }).success).toBe(false);
  });
});

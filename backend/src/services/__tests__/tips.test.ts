import { describe, it, expect } from 'vitest';
import { resolveTipCents, tipRequestSchema, tipConfigSchema, customTipCapCents, TIP_MAX_CENTS } from '../tips';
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

describe('custom tip cap', () => {
  const withCap = (tipCustomCap?: unknown) => ({ ...on, config: { tipCustomCap } }) as Parameters<typeof resolveTipCents>[2];

  it('defaults to the whole pre-tax base', () => {
    expect(resolveTipCents({ amountCents: 1000 }, 1000, on)).toBe(1000);
    expect(() => resolveTipCents({ amountCents: 1001 }, 1000, on)).toThrow('more than the shop allows');
    expect(customTipCapCents(on, 1000)).toBe(1000);
  });

  it('caps at a percent of the base', () => {
    const cfg = withCap({ type: 'percent', bps: 5000 });
    expect(resolveTipCents({ amountCents: 500 }, 1000, cfg)).toBe(500);
    expect(() => resolveTipCents({ amountCents: 501 }, 1000, cfg)).toThrow(ValidationError);
    expect(resolveTipCents({ amountCents: 2000 }, 1000, withCap({ type: 'percent', bps: 20000 }))).toBe(2000);
  });

  it('caps at a fixed amount whatever the base', () => {
    const cfg = withCap({ type: 'fixed', cents: 300 });
    expect(resolveTipCents({ amountCents: 300 }, 100000, cfg)).toBe(300);
    expect(() => resolveTipCents({ amountCents: 301 }, 100000, cfg)).toThrow(ValidationError);
  });

  it('with no cap still stops at the typo guard, and never limits a preset', () => {
    const cfg = withCap({ type: 'none' });
    expect(customTipCapCents(cfg, 10)).toBe(TIP_MAX_CENTS);
    expect(resolveTipCents({ amountCents: 90000 }, 10, cfg)).toBe(90000);
    expect(resolveTipCents({ presetBps: 2000 }, 1000, withCap({ type: 'fixed', cents: 0 }))).toBe(200);
  });

  it('validates the stored cap', () => {
    const ok = (tipCustomCap: unknown) => tipConfigSchema.safeParse({ tipCustomCap }).success;
    expect(ok({ type: 'percent', bps: 0 })).toBe(true);
    expect(ok({ type: 'percent', bps: 50000 })).toBe(true);
    expect(ok({ type: 'fixed', cents: 1_000_000 })).toBe(true);
    expect(ok({ type: 'none' })).toBe(true);
    expect(ok({ type: 'percent', bps: 50001 })).toBe(false);
    expect(ok({ type: 'percent', bps: -1 })).toBe(false);
    expect(ok({ type: 'fixed', cents: 1.5 })).toBe(false);
    expect(ok({ type: 'fixed', cents: 1_000_001 })).toBe(false);
    expect(ok({ type: 'none', bps: 1 })).toBe(false);
    expect(ok({ type: 'other' })).toBe(false);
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

import { describe, it, expect } from 'vitest';
import {
  DEFAULT_DONATION_LABEL,
  DEFAULT_DONATION_MAX_CENTS,
  donationConfigSchema,
  donationRequestSchema,
  resolveDonation,
} from '../donations';

const on = { features: { donations: true }, config: {} };

describe('resolveDonation', () => {
  it('returns nothing when no donation was asked for, even with the feature off', () => {
    expect(resolveDonation({ features: {} }, undefined)).toBeUndefined();
    expect(resolveDonation(null, undefined)).toBeUndefined();
  });

  it('refuses a donation while the feature is off', () => {
    expect(() => resolveDonation({ features: {} }, { amountCents: 500 })).toThrow(/not enabled/);
    expect(() => resolveDonation(null, { amountCents: 500 })).toThrow(/not enabled/);
  });

  it('uses the default label and cap', () => {
    expect(resolveDonation(on, { amountCents: 1 })).toEqual({ cents: 1, label: DEFAULT_DONATION_LABEL });
    expect(resolveDonation(on, { amountCents: DEFAULT_DONATION_MAX_CENTS })?.cents).toBe(100_000);
    expect(() => resolveDonation(on, { amountCents: DEFAULT_DONATION_MAX_CENTS + 1 })).toThrow(/at most \$1000\.00/);
  });

  it('honors the admin cap and label', () => {
    const settings = { features: { donations: true }, config: { donationMaxCents: 2500, donationLabel: 'Mission trip' } };
    expect(resolveDonation(settings, { amountCents: 2500 })).toEqual({ cents: 2500, label: 'Mission trip' });
    expect(() => resolveDonation(settings, { amountCents: 2501 })).toThrow(/at most \$25\.00/);
  });
});

describe('donation schemas', () => {
  it.each([0, -1, 1.5, '5'])('refuses a request amount of %s', (amountCents) => {
    expect(donationRequestSchema.safeParse({ amountCents }).success).toBe(false);
  });

  it('refuses any other key, so a client cannot name a total or a tax', () => {
    expect(donationRequestSchema.safeParse({ amountCents: 100, taxCents: 5 }).success).toBe(false);
    expect(donationRequestSchema.safeParse({ amountCents: 100 }).success).toBe(true);
  });

  it('validates the settings', () => {
    expect(donationConfigSchema.safeParse({}).success).toBe(true);
    expect(donationConfigSchema.safeParse({ donationPresetsCents: [100, 500], donationMaxCents: 5000, donationLabel: 'Gift', donationReceiptNote: null }).success).toBe(true);
    expect(donationConfigSchema.safeParse({ donationPresetsCents: [0] }).success).toBe(false);
    expect(donationConfigSchema.safeParse({ donationPresetsCents: Array(9).fill(100) }).success).toBe(false);
    expect(donationConfigSchema.safeParse({ donationMaxCents: 0 }).success).toBe(false);
    expect(donationConfigSchema.safeParse({ donationLabel: '' }).success).toBe(false);
    expect(donationConfigSchema.safeParse({ donationReceiptNote: 'x'.repeat(301) }).success).toBe(false);
  });
});

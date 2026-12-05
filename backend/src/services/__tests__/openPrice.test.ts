import { describe, it, expect } from 'vitest';
import {
  resolveOpenPrices,
  openPriceConfigSchema,
  DEFAULT_OPEN_PRICE_MAX_CENTS,
} from '../openPrice';
import { ValidationError } from '../../utils/errors';

const ON = { features: { openPrice: true } };
const ITEM = { name: 'Item', openPrice: true };
const TEA = { name: 'Tea', openPrice: false };

const catalog = (...entries: Array<[string, object]>) => new Map(entries) as Map<string, never>;
const line = (openPriceCents?: number, productId = 'item') => [{ productId, quantity: 2, openPriceCents }];

describe('resolveOpenPrices', () => {
  it('honors an amount inside the default bounds on an allowed register', () => {
    expect(resolveOpenPrices(line(250), catalog(['item', ITEM]), ON, true)).toEqual([
      { index: 0, productId: 'item', name: 'Item', quantity: 2, unitPriceCents: 250 },
    ]);
  });

  it('refuses when the feature is off', () => {
    expect(() => resolveOpenPrices(line(250), catalog(['item', ITEM]), {}, true)).toThrow('not enabled');
  });

  it('refuses on a register that is not marked for manual prices', () => {
    expect(() => resolveOpenPrices(line(250), catalog(['item', ITEM]), ON, false)).toThrow('not set up');
  });

  it('refuses amounts outside the store default bounds', () => {
    expect(() => resolveOpenPrices(line(0), catalog(['item', ITEM]), ON, true)).toThrow(ValidationError);
    expect(() => resolveOpenPrices(line(DEFAULT_OPEN_PRICE_MAX_CENTS + 1), catalog(['item', ITEM]), ON, true)).toThrow(
      ValidationError
    );
  });

  it('refuses a fractional amount', () => {
    expect(() => resolveOpenPrices(line(10.5), catalog(['item', ITEM]), ON, true)).toThrow(ValidationError);
  });

  it('uses the store config bounds when the product sets none', () => {
    const settings = { ...ON, config: { openPriceMinCents: 100, openPriceMaxCents: 500 } };
    expect(() => resolveOpenPrices(line(99), catalog(['item', ITEM]), settings, true)).toThrow(ValidationError);
    expect(() => resolveOpenPrices(line(501), catalog(['item', ITEM]), settings, true)).toThrow(ValidationError);
    expect(resolveOpenPrices(line(500), catalog(['item', ITEM]), settings, true)).toHaveLength(1);
  });

  it('prefers the product bounds over the store config', () => {
    const settings = { ...ON, config: { openPriceMinCents: 100, openPriceMaxCents: 500 } };
    const product = { ...ITEM, openPriceMinCents: 5, openPriceMaxCents: 9000 };
    expect(resolveOpenPrices(line(5), catalog(['item', product]), settings, true)).toHaveLength(1);
    expect(resolveOpenPrices(line(9000), catalog(['item', product]), settings, true)).toHaveLength(1);
    expect(() => resolveOpenPrices(line(9001), catalog(['item', product]), settings, true)).toThrow(ValidationError);
  });

  it('refuses the field on a normal product', () => {
    expect(() => resolveOpenPrices(line(100, 'tea'), catalog(['tea', TEA]), ON, true)).toThrow('does not take');
  });

  it('refuses an open-price product with no amount', () => {
    expect(() => resolveOpenPrices(line(undefined), catalog(['item', ITEM]), ON, true)).toThrow('Enter a price');
  });

  it('leaves a normal product with no amount, and an unknown product, alone', () => {
    expect(resolveOpenPrices(line(undefined, 'tea'), catalog(['tea', TEA]), ON, false)).toEqual([]);
    expect(resolveOpenPrices(line(100, 'ghost'), catalog(), ON, true)).toEqual([]);
  });
});

describe('openPriceConfigSchema', () => {
  it('accepts whole-cent bounds in order and rejects the rest', () => {
    expect(openPriceConfigSchema.safeParse({}).success).toBe(true);
    expect(openPriceConfigSchema.safeParse({ openPriceMinCents: 1, openPriceMaxCents: 5000 }).success).toBe(true);
    expect(openPriceConfigSchema.safeParse({ openPriceMinCents: 0 }).success).toBe(false);
    expect(openPriceConfigSchema.safeParse({ openPriceMaxCents: 1.5 }).success).toBe(false);
    expect(openPriceConfigSchema.safeParse({ openPriceMinCents: 900, openPriceMaxCents: 100 }).success).toBe(false);
  });
});

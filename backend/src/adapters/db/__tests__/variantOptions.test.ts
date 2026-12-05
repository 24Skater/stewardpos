import { describe, it, expect } from 'vitest';
import { normalizeVariantOptions } from '../variantOptions';

describe('normalizeVariantOptions', () => {
  it('turns legacy size and color into Size and Color options', () => {
    expect(normalizeVariantOptions({ size: 'M', color: 'Red' })).toEqual({
      options: [{ type: 'Size', value: 'M' }, { type: 'Color', value: 'Red' }],
      size: 'M',
      color: 'Red',
    });
  });

  it('derives the legacy columns from options, matching type names case-insensitively', () => {
    const out = normalizeVariantOptions({ options: [{ type: 'color', value: 'Blue' }, { type: 'Flavor', value: 'Mint' }] });

    expect(out.color).toBe('Blue');
    expect(out.size).toBeNull();
    expect(out.options).toEqual([{ type: 'Color', value: 'Blue' }, { type: 'Flavor', value: 'Mint' }]);
  });

  it('lets an explicit option win over the legacy field of the same type', () => {
    const out = normalizeVariantOptions({ size: 'S', options: [{ type: 'Size', value: 'XL' }] });

    expect(out.size).toBe('XL');
    expect(out.options).toEqual([{ type: 'Size', value: 'XL' }]);
  });

  it('ignores empty legacy fields', () => {
    expect(normalizeVariantOptions({ size: '', color: undefined })).toEqual({ options: [], size: null, color: null });
  });
});

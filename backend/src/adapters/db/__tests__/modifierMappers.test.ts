import { describe, it, expect } from 'vitest';
import {
  buildModifierGroups,
  buildProductModifierGroups,
  mapModifierOption,
  mapOrderItemModifierRow,
} from '../types';

const optionRow = (over = {}) => ({
  id: 'o1',
  group_id: 'g1',
  name: 'Oat',
  price_delta_cents: '75',
  sort_order: 2,
  is_default: 1,
  sold_out: false,
  ...over,
});

describe('modifier row mappers', () => {
  it('maps cents (string or number) to dollars and 0/1 or booleans to booleans', () => {
    expect(mapModifierOption(optionRow())).toEqual({
      id: 'o1', groupId: 'g1', name: 'Oat', priceDelta: 0.75, sortOrder: 2, isDefault: true, soldOut: false,
    });
    expect(mapModifierOption(optionRow({ price_delta_cents: -50, sold_out: 1 }))).toMatchObject({ priceDelta: -0.5, soldOut: true });
  });

  it('nests options under their group and keeps a null maximum as unlimited', () => {
    const groups = buildModifierGroups(
      [
        { id: 'g1', name: 'Milk', default_min_selections: 0, default_max_selections: null, default_is_required: 0 },
        { id: 'g2', name: 'Size', default_min_selections: '1', default_max_selections: '1', default_is_required: true },
      ],
      [optionRow(), optionRow({ id: 'o2', group_id: 'g2' })]
    );
    expect(groups[0]).toMatchObject({ defaultMaxSelections: null, defaultIsRequired: false });
    expect(groups[0].options.map((o) => o.id)).toEqual(['o1']);
    expect(groups[1]).toMatchObject({ defaultMinSelections: 1, defaultMaxSelections: 1, defaultIsRequired: true });
    expect(groups[1].options.map((o) => o.id)).toEqual(['o2']);
  });

  it('applies binding overrides over group defaults, including an override to not required', () => {
    const base = {
      group_id: 'g1', name: 'Milk', sort_order: 0,
      default_min_selections: 1, default_max_selections: 3, default_is_required: 1,
      override_min: null, override_max: null, override_is_required: null,
    };
    const [inherited, overridden, unlimited] = buildProductModifierGroups(
      [
        base,
        { ...base, override_min: 0, override_max: 2, override_is_required: 0 },
        { ...base, default_max_selections: null },
      ],
      [optionRow()]
    );
    expect(inherited).toMatchObject({ minSelections: 1, maxSelections: 3, isRequired: true });
    expect(overridden).toMatchObject({ minSelections: 0, maxSelections: 2, isRequired: false });
    expect(unlimited.maxSelections).toBeNull();
    expect(inherited.options).toHaveLength(1);
  });

  it('maps an order item modifier snapshot', () => {
    expect(mapOrderItemModifierRow({ option_id: null, name: 'Oat', price_delta_cents: 75 })).toEqual({
      optionId: null, name: 'Oat', priceDelta: 0.75,
    });
    expect(mapOrderItemModifierRow({ option_id: 'o1', name: 'Oat', price_delta_cents: 0 }).optionId).toBe('o1');
  });
});

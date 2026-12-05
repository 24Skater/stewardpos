import { expect, it } from 'vitest';
import { describeSqlite, seedProduct, useFreshSqlite } from './sqliteHarness';
import { ValidationError } from '../../../utils/errors';

const GROUP = { name: 'Size', defaultMinSelections: 1, defaultMaxSelections: 1, defaultIsRequired: true };
const OPTION = { name: 'Large', priceDelta: 1.5, sortOrder: 1, isDefault: false, soldOut: false };

describeSqlite('modifier CRUD on SQLite', () => {
  const h = useFreshSqlite();

  it('creates, patches (including max to unlimited), lists and soft-deletes a group', async () => {
    const g = await h.adapter.createModifierGroup(GROUP);
    expect(g).toMatchObject({ ...GROUP, options: [] });
    expect(await h.adapter.updateModifierGroup(g.id, { name: 'Cup size' })).toMatchObject({
      name: 'Cup size',
      defaultMaxSelections: 1,
      defaultIsRequired: true,
    });
    expect(await h.adapter.updateModifierGroup(g.id, { defaultMaxSelections: null, defaultIsRequired: false })).toMatchObject({
      defaultMaxSelections: null,
      defaultIsRequired: false,
      defaultMinSelections: 1,
    });
    expect((await h.adapter.listModifierGroups()).map((x) => x.id)).toContain(g.id);
    expect(await h.adapter.deleteModifierGroup(g.id)).toBe(true);
    expect(await h.adapter.deleteModifierGroup(g.id)).toBe(false);
    expect((await h.adapter.listModifierGroups()).map((x) => x.id)).not.toContain(g.id);
    expect(await h.adapter.updateModifierGroup(g.id, { name: 'x' })).toBeNull();
    expect(await h.adapter.updateModifierGroup('missing', { name: 'x' })).toBeNull();
  });

  it('manages options, priced in dollars and stored as cents', async () => {
    const g = await h.adapter.createModifierGroup(GROUP);
    const o = await h.adapter.createModifierOption(g.id, OPTION);
    expect(o).toMatchObject({ ...OPTION, groupId: g.id });
    expect(h.db.prepare('SELECT price_delta_cents AS c FROM modifier_options WHERE id = ?').get(o!.id)).toEqual({ c: 150 });
    expect(await h.adapter.updateModifierOption(o!.id, { priceDelta: -0.25, soldOut: true })).toMatchObject({
      priceDelta: -0.25,
      soldOut: true,
      name: 'Large',
    });
    expect((await h.adapter.listModifierGroups()).find((x) => x.id === g.id)?.options.map((x) => x.id)).toEqual([o!.id]);
    expect(await h.adapter.createModifierOption('missing', OPTION)).toBeNull();
    expect(await h.adapter.updateModifierOption('missing', { name: 'x' })).toBeNull();
    expect(await h.adapter.deleteModifierOption(o!.id)).toBe(true);
    expect(await h.adapter.deleteModifierOption(o!.id)).toBe(false);
    expect((await h.adapter.listModifierGroups()).find((x) => x.id === g.id)?.options).toEqual([]);
  });

  it('binds groups to a product with overrides, and hides deleted groups and options', async () => {
    const { productId } = await seedProduct(h.adapter, 'Latte');
    const size = await h.adapter.createModifierGroup(GROUP);
    const extras = await h.adapter.createModifierGroup({ ...GROUP, name: 'Extras', defaultMinSelections: 0, defaultMaxSelections: null, defaultIsRequired: false });
    const large = await h.adapter.createModifierOption(size.id, OPTION);
    const gone = await h.adapter.createModifierOption(size.id, { ...OPTION, name: 'Gone' });
    await h.adapter.deleteModifierOption(gone!.id);

    const bound = await h.adapter.setProductModifierGroups(productId, [
      { groupId: extras.id, sortOrder: 2, overrideMin: 1, overrideMax: 3, overrideIsRequired: true },
      { groupId: size.id, sortOrder: 1, overrideMin: null, overrideMax: null, overrideIsRequired: null },
    ]);
    expect(bound.map((g) => g.groupId)).toEqual([size.id, extras.id]);
    expect(bound[0]).toMatchObject({ minSelections: 1, maxSelections: 1, isRequired: true });
    expect(bound[0].options.map((o) => o.id)).toEqual([large!.id]);
    expect(bound[1]).toMatchObject({ minSelections: 1, maxSelections: 3, isRequired: true });

    const product = await h.adapter.getProductById(productId);
    expect(product).toMatchObject({ soldOut: false });
    expect(product.modifierGroups.map((g: { groupId: string }) => g.groupId)).toEqual([size.id, extras.id]);

    await h.adapter.deleteModifierGroup(extras.id);
    expect((await h.adapter.listProductModifierGroups(productId)).map((g) => g.groupId)).toEqual([size.id]);
  });

  it('replaces bindings atomically: an unknown group leaves the old ones in place', async () => {
    const { productId } = await seedProduct(h.adapter, 'Mocha');
    const size = await h.adapter.createModifierGroup(GROUP);
    const keep = { groupId: size.id, sortOrder: 0, overrideMin: null, overrideMax: null, overrideIsRequired: null };
    await h.adapter.setProductModifierGroups(productId, [keep]);
    await expect(h.adapter.setProductModifierGroups(productId, [{ ...keep, groupId: 'nope' }])).rejects.toBeInstanceOf(ValidationError);
    expect((await h.adapter.listProductModifierGroups(productId)).map((g) => g.groupId)).toEqual([size.id]);
    await expect(h.adapter.setProductModifierGroups('no-such-product', [keep])).rejects.toBeInstanceOf(ValidationError);
    expect(await h.adapter.setProductModifierGroups(productId, [])).toEqual([]);
  });

  it('flags products with groups in the catalog list', async () => {
    const { productId } = await seedProduct(h.adapter, 'Latte');
    const g = await h.adapter.createModifierGroup(GROUP);
    const flag = async () => (await h.adapter.getAllProducts()).products.find((p) => p.id === productId)?.hasModifiers;
    expect(await flag()).toBe(false);
    await h.adapter.setProductModifierGroups(productId, [
      { groupId: g.id, sortOrder: 0, overrideMin: null, overrideMax: null, overrideIsRequired: null },
    ]);
    expect(await flag()).toBe(true);
    await h.adapter.deleteModifierGroup(g.id);
    expect(await flag()).toBe(false);
  });

  it('flags a product sold out', async () => {
    const { productId } = await seedProduct(h.adapter, 'Scone');
    expect(await h.adapter.setProductSoldOut(productId, true)).toBe(true);
    expect((await h.adapter.getProductById(productId)).soldOut).toBe(true);
    expect((await h.adapter.getAllProducts()).products.find((p) => p.id === productId)?.soldOut).toBe(true);
    expect(await h.adapter.setProductSoldOut(productId, false)).toBe(true);
    expect(await h.adapter.setProductSoldOut('missing', true)).toBe(false);
  });

  it('stores the chosen options on the order line and returns them with the order', async () => {
    const { productId, variantId } = await seedProduct(h.adapter, 'Flat White');
    const g = await h.adapter.createModifierGroup(GROUP);
    const o = await h.adapter.createModifierOption(g.id, OPTION);
    const order = await h.adapter.createOrder({
      items: [
        {
          productId, variantId, nameSnapshot: 'Flat White', quantity: 1, unitPrice: 6.5, lineTotal: 6.5,
          modifiers: [{ optionId: o!.id, name: 'Large', priceDelta: 1.5 }],
        },
        { productId, variantId, nameSnapshot: 'Flat White', quantity: 1, unitPrice: 5, lineTotal: 5, modifiers: [] },
      ],
      subtotal: 11.5, total: 11.5, paymentMethod: 'Cash',
    });
    expect((order.items as { modifiers: unknown[] }[]).map((i) => i.modifiers.length)).toEqual([1, 0]);

    // The receipt survives the option being renamed away and deleted.
    await h.adapter.updateModifierOption(o!.id, { name: 'Venti', priceDelta: 9 });
    await h.adapter.deleteModifierOption(o!.id);
    const fetched = (await h.adapter.getOrderById(String(order.id))) as { items: { id: string; modifiers: unknown[] }[] };
    const withMods = fetched.items.find((i) => i.modifiers.length === 1);
    expect(withMods?.modifiers).toEqual([{ optionId: o!.id, name: 'Large', priceDelta: 1.5 }]);
    expect(fetched.items.find((i) => i.modifiers.length === 0)).toBeDefined();
  });
});

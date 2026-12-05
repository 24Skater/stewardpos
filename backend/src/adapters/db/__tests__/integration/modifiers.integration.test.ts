import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { connect, cleanup, tag, type Harness } from './harness';
import { ValidationError } from '../../../../utils/errors';

/**
 * Modifier SQL against a real Postgres: soft deletes, binding overrides, the
 * atomic binding replace, and the option snapshot written with an order line.
 * Everything is found by the id it created; names carry a unique mark so the
 * cleanup below only ever touches this suite's rows.
 */
let h: Harness;
const mark = tag();
const UNKNOWN = '00000000-0000-0000-0000-0000000000ff';
const MALFORMED = 'not-a-uuid';
const orderIds: string[] = [];

const GROUP = (name: string) => ({
  name: `${mark}${name}`,
  defaultMinSelections: 1,
  defaultMaxSelections: 1,
  defaultIsRequired: true,
});
const OPTION = (name: string) => ({ name: `${mark}${name}`, priceDelta: 1.5, sortOrder: 1, isDefault: false, soldOut: false });
const bind = (groupId: string, over = {}) => ({
  groupId, sortOrder: 0, overrideMin: null, overrideMax: null, overrideIsRequired: null, ...over,
});

async function newProduct(name: string): Promise<{ productId: string; variantId: string }> {
  const product = await h.adapter.createProduct({
    name: `${mark} ${name}`, description: mark, category: `${mark}Cat`, basePrice: 5, variants: [],
  });
  const productId = String(product!.id);
  const variant = await h.adapter.createVariant(productId, { sku: `${mark}-${name}`, stock: 100 });
  return { productId, variantId: String(variant!.id) };
}

beforeAll(async () => {
  h = await connect();
}, 30_000);

afterAll(async () => {
  if (orderIds.length > 0) {
    await h.query('DELETE FROM orders WHERE id = ANY($1::uuid[])', [orderIds]);
  }
  await h.query('DELETE FROM modifier_groups WHERE name LIKE $1', [`${mark}%`]);
  await cleanup(h, mark);
  await h.close();
});

describe('modifier groups and options', () => {
  it('creates, patches (max to unlimited), lists and soft-deletes a group', async () => {
    const g = await h.adapter.createModifierGroup(GROUP('Size'));
    expect(g).toMatchObject({ ...GROUP('Size'), options: [] });
    expect(await h.adapter.updateModifierGroup(g.id, { defaultIsRequired: false })).toMatchObject({
      defaultIsRequired: false,
      defaultMaxSelections: 1,
      name: `${mark}Size`,
    });
    expect(await h.adapter.updateModifierGroup(g.id, { defaultMaxSelections: null })).toMatchObject({
      defaultMaxSelections: null,
      defaultMinSelections: 1,
    });
    expect((await h.adapter.listModifierGroups()).map((x) => x.id)).toContain(g.id);
    expect(await h.adapter.deleteModifierGroup(g.id)).toBe(true);
    expect(await h.adapter.deleteModifierGroup(g.id)).toBe(false);
    expect((await h.adapter.listModifierGroups()).map((x) => x.id)).not.toContain(g.id);
    expect(await h.adapter.updateModifierGroup(g.id, { name: 'x' })).toBeNull();
  });

  it('treats unknown and malformed ids as not found', async () => {
    expect(await h.adapter.updateModifierGroup(UNKNOWN, { name: 'x' })).toBeNull();
    expect(await h.adapter.updateModifierGroup(MALFORMED, { name: 'x' })).toBeNull();
    expect(await h.adapter.deleteModifierGroup(MALFORMED)).toBe(false);
    expect(await h.adapter.createModifierOption(UNKNOWN, OPTION('x'))).toBeNull();
    expect(await h.adapter.createModifierOption(MALFORMED, OPTION('x'))).toBeNull();
    expect(await h.adapter.updateModifierOption(UNKNOWN, { name: 'x' })).toBeNull();
    expect(await h.adapter.updateModifierOption(MALFORMED, { name: 'x' })).toBeNull();
    expect(await h.adapter.deleteModifierOption(MALFORMED)).toBe(false);
    expect(await h.adapter.listProductModifierGroups(MALFORMED)).toEqual([]);
    expect(await h.adapter.setProductSoldOut(UNKNOWN, true)).toBe(false);
    expect(await h.adapter.setProductSoldOut(MALFORMED, true)).toBe(false);
  });

  it('manages options, priced in dollars and stored as BIGINT cents', async () => {
    const g = await h.adapter.createModifierGroup(GROUP('Milk'));
    const o = await h.adapter.createModifierOption(g.id, OPTION('Oat'));
    expect(o).toMatchObject({ ...OPTION('Oat'), groupId: g.id });
    const stored = await h.query('SELECT price_delta_cents FROM modifier_options WHERE id = $1', [o!.id]);
    expect(Number(stored.rows[0].price_delta_cents)).toBe(150);
    expect(await h.adapter.updateModifierOption(o!.id, { priceDelta: -0.25, soldOut: true })).toMatchObject({
      priceDelta: -0.25,
      soldOut: true,
      name: `${mark}Oat`,
    });
    expect((await h.adapter.listModifierGroups()).find((x) => x.id === g.id)?.options.map((x) => x.id)).toEqual([o!.id]);
    expect(await h.adapter.deleteModifierOption(o!.id)).toBe(true);
    expect(await h.adapter.deleteModifierOption(o!.id)).toBe(false);
    expect((await h.adapter.listModifierGroups()).find((x) => x.id === g.id)?.options).toEqual([]);
  });
});

describe('product bindings', () => {
  it('applies overrides, orders by sort order, and hides deleted groups and options', async () => {
    const { productId } = await newProduct('Latte');
    const size = await h.adapter.createModifierGroup(GROUP('BSize'));
    const extras = await h.adapter.createModifierGroup({ ...GROUP('BExtras'), defaultMinSelections: 0, defaultMaxSelections: null, defaultIsRequired: false });
    const large = await h.adapter.createModifierOption(size.id, OPTION('Large'));
    const gone = await h.adapter.createModifierOption(size.id, OPTION('Gone'));
    await h.adapter.deleteModifierOption(gone!.id);

    const bound = await h.adapter.setProductModifierGroups(productId, [
      bind(extras.id, { sortOrder: 2, overrideMin: 1, overrideMax: 3, overrideIsRequired: true }),
      bind(size.id, { sortOrder: 1 }),
    ]);
    expect(bound.map((g) => g.groupId)).toEqual([size.id, extras.id]);
    expect(bound[0]).toMatchObject({ minSelections: 1, maxSelections: 1, isRequired: true });
    expect(bound[0].options.map((o) => o.id)).toEqual([large!.id]);
    expect(bound[1]).toMatchObject({ minSelections: 1, maxSelections: 3, isRequired: true });

    const product = (await h.adapter.getProductById(productId)) as Record<string, any>;
    expect(product.soldOut).toBe(false);
    expect(product.modifierGroups.map((g: { groupId: string }) => g.groupId)).toEqual([size.id, extras.id]);

    await h.adapter.deleteModifierGroup(extras.id);
    expect((await h.adapter.listProductModifierGroups(productId)).map((g) => g.groupId)).toEqual([size.id]);
  });

  it('replaces atomically: an unknown group or product is a ValidationError and changes nothing', async () => {
    const { productId } = await newProduct('Mocha');
    const size = await h.adapter.createModifierGroup(GROUP('CSize'));
    await h.adapter.setProductModifierGroups(productId, [bind(size.id)]);
    await expect(h.adapter.setProductModifierGroups(productId, [bind(UNKNOWN)])).rejects.toBeInstanceOf(ValidationError);
    await expect(h.adapter.setProductModifierGroups(productId, [bind(MALFORMED)])).rejects.toBeInstanceOf(ValidationError);
    await expect(h.adapter.setProductModifierGroups(UNKNOWN, [bind(size.id)])).rejects.toBeInstanceOf(ValidationError);
    expect((await h.adapter.listProductModifierGroups(productId)).map((g) => g.groupId)).toEqual([size.id]);
    expect(await h.adapter.setProductModifierGroups(productId, [])).toEqual([]);
  });

  it('flags a product sold out and reads it back from both product reads', async () => {
    const { productId } = await newProduct('Scone');
    expect(await h.adapter.setProductSoldOut(productId, true)).toBe(true);
    expect(((await h.adapter.getProductById(productId)) as Record<string, any>).soldOut).toBe(true);
    const list = await h.adapter.getAllProducts({ q: `${mark} Scone` });
    expect(list.products.find((p: Record<string, unknown>) => p.id === productId)?.soldOut).toBe(true);
    expect(await h.adapter.setProductSoldOut(productId, false)).toBe(true);
  });
});

describe('order line modifiers', () => {
  it('snapshots the chosen options on the line, returned by create and by getOrderById', async () => {
    const { productId, variantId } = await newProduct('Flat White');
    const g = await h.adapter.createModifierGroup(GROUP('DSize'));
    const o = await h.adapter.createModifierOption(g.id, OPTION('Large'));
    const line = (modifiers: unknown[]) => ({
      productId, variantId, nameSnapshot: `${mark} Flat White`, quantity: 1,
      unitPrice: modifiers.length ? 6.5 : 5, lineTotal: modifiers.length ? 6.5 : 5, modifiers,
    });
    const order = await h.adapter.createOrder({
      items: [line([{ optionId: o!.id, name: `${mark}Large`, priceDelta: 1.5 }]), line([])],
      subtotal: 11.5, total: 11.5, paymentMethod: 'Cash',
    });
    orderIds.push(String(order.id));
    expect((order.items as { modifiers: unknown[] }[]).map((i) => i.modifiers.length).sort()).toEqual([0, 1]);

    // The receipt survives the option being renamed and deleted.
    await h.adapter.updateModifierOption(o!.id, { name: `${mark}Venti`, priceDelta: 9 });
    await h.adapter.deleteModifierOption(o!.id);
    const fetched = (await h.adapter.getOrderById(String(order.id))) as { items: { modifiers: unknown[] }[] };
    expect(fetched.items.find((i) => i.modifiers.length === 1)?.modifiers).toEqual([
      { optionId: o!.id, name: `${mark}Large`, priceDelta: 1.5 },
    ]);
    expect(fetched.items.find((i) => i.modifiers.length === 0)).toBeDefined();
    const stored = await h.query('SELECT price_delta_cents FROM order_item_modifiers WHERE option_id = $1', [o!.id]);
    expect(stored.rows.map((r) => Number(r.price_delta_cents))).toEqual([150]);
  });
});

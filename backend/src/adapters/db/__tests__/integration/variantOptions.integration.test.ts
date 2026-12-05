import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import { connect, cleanup, tag, type Harness } from './harness';

/**
 * Generic variant option sets against a real Postgres: a "Flavor" type end to
 * end, the legacy size/color mirror, and the 045 backfill for variants that
 * predate the option tables.
 */
let h: Harness;
const mark = tag();

type Row = Record<string, any>;

const MIGRATION = fs.readFileSync(
  path.join(__dirname, '../../../../../migrations/postgres/045_variant_options.sql'),
  'utf8'
);

async function makeProduct(name: string): Promise<string> {
  const p = await h.adapter.createProduct({ name: `${mark} ${name}`, description: mark, category: `${mark}Cat`, basePrice: 4 });
  return String(p!.id);
}

const variantsOf = async (productId: string): Promise<Row[]> =>
  ((await h.adapter.getProductById(productId)) as Row).variants;

beforeAll(async () => {
  h = await connect();
}, 30_000);

afterAll(async () => {
  await cleanup(h, mark);
  await h.close();
});

describe('generic option sets', () => {
  it('creates a Flavor variant, lists it, and updates it', async () => {
    const pid = await makeProduct('Gum');
    const mint = await h.adapter.createVariant(pid, { sku: `${mark}-MINT`, stock: 3, options: [{ type: 'Flavor', value: 'Mint' }] });
    await h.adapter.createVariant(pid, { sku: `${mark}-MANGO`, stock: 3, options: [{ type: 'Flavor', value: 'Mango' }] });

    const listed = await variantsOf(pid);
    const found = listed.find((v) => v.id === mint!.id)!;
    expect(found.options).toEqual([{ type: 'Flavor', value: 'Mint', sortOrder: 0 }]);
    expect(listed).toHaveLength(2);

    const updated = await h.adapter.updateVariant(pid, String(mint!.id), { options: [{ type: 'Flavor', value: 'Spearmint' }] });
    expect(updated!.options).toEqual([{ type: 'Flavor', value: 'Spearmint', sortOrder: 0 }]);
  });

  it('writes Size/Color options into the legacy columns', async () => {
    const created = (await h.adapter.createProduct({
      name: `${mark} Tee`, description: mark, category: `${mark}Cat`, basePrice: 9,
      variants: [{ size: 'M', options: [{ type: 'color', value: 'Red' }], stock: 1 }],
    })) as Row;

    expect(created.variants[0]).toMatchObject({ size: 'M', color: 'Red' });
    const listed = await variantsOf(String(created.id));
    expect(listed[0].options.map((o: Row) => o.type)).toEqual(['Size', 'Color']);
  });
});

describe('migration 045 backfill', () => {
  it('keeps pre-existing size/color variants selectable and is safe to re-run', async () => {
    const pid = await makeProduct('Legacy Tee');
    const other = await makeProduct('Legacy Mug');
    const ins = (product: string, size: string | null, color: string | null) =>
      h.query(
        'INSERT INTO product_variants (product_id, size, color, stock) VALUES ($1, $2, $3, 5) RETURNING id',
        [product, size, color]
      );
    const a = String((await ins(pid, 'S', 'Red')).rows[0].id);
    const b = String((await ins(pid, 'L', null)).rows[0].id);
    const c = String((await ins(other, null, 'Blue')).rows[0].id);

    await h.query(MIGRATION);
    await h.query(MIGRATION);

    const tee = await variantsOf(pid);
    const pairs = (v: Row) => v.options.map((o: Row) => [o.type, o.value]);
    expect(pairs(tee.find((v) => v.id === a)!)).toEqual([['Size', 'S'], ['Color', 'Red']]);
    expect(pairs(tee.find((v) => v.id === b)!)).toEqual([['Size', 'L']]);
    expect(pairs((await variantsOf(other)).find((v) => v.id === c)!)).toEqual([['Color', 'Blue']]);

    const types = await h.query('SELECT name FROM variant_option_types WHERE product_id = $1 ORDER BY sort_order', [other]);
    expect(types.rows.map((r) => r.name)).toEqual(['Color']);
  });
});

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { connect, type Harness } from './harness';
import { ValidationError } from '../../../../utils/errors';

/**
 * Migration 044 against a real Postgres: open-price columns on products, the
 * register flag, and the quick_keys grid. Rows are found by the ids this file
 * created, never by position, because the database is shared with other suites.
 */
let h: Harness;
const mark = `opk${Math.random().toString(36).slice(2, 8)}`;
const productIds: string[] = [];
const registerIds: string[] = [];
const MAIN_LOCATION = '00000000-0000-0000-0000-0000000000a1';
let registerSeq = 0;

async function product(name: string, extra: Record<string, unknown> = {}): Promise<string> {
  const created = await h.adapter.createProduct({ name: `${mark} ${name}`, category: mark, basePrice: 0, ...extra });
  productIds.push(String(created.id));
  return String(created.id);
}

async function register(): Promise<string> {
  registerSeq += 1;
  const { rows } = await h.query(
    `INSERT INTO registers (org_id, location_id, name, register_number, display_code)
     SELECT l.org_id, l.id, $2, $3, $4 FROM locations l WHERE l.id = $1 RETURNING id`,
    [MAIN_LOCATION, `${mark} till ${registerSeq}`, 900000 + registerSeq * 7 + Math.floor(Math.random() * 5000) * 100, `${mark}-${registerSeq}`.toUpperCase()]
  );
  registerIds.push(String(rows[0].id));
  return String(rows[0].id);
}

beforeAll(async () => {
  h = await connect();
}, 30_000);

afterAll(async () => {
  if (registerIds.length > 0) await h.query('DELETE FROM quick_keys WHERE register_id = ANY($1::uuid[])', [registerIds]);
  if (productIds.length > 0) await h.query('DELETE FROM products WHERE id = ANY($1::uuid[])', [productIds]);
  if (registerIds.length > 0) await h.query('DELETE FROM registers WHERE id = ANY($1::uuid[])', [registerIds]);
  await h.close();
});

describe('open-price columns', () => {
  it('default to a normal item, and round-trip bounds as numbers', async () => {
    const plain = await product('plain');
    expect(await h.adapter.getProductById(plain)).toMatchObject({
      openPrice: false,
      openPriceMinCents: null,
      openPriceMaxCents: null,
    });

    const id = await product('open', { openPrice: true, openPriceMinCents: 50, openPriceMaxCents: 9000 });
    expect(await h.adapter.getProductById(id)).toMatchObject({ openPrice: true, openPriceMinCents: 50, openPriceMaxCents: 9000 });
    expect(await h.adapter.updateProduct(id, { name: `${mark} open 2` })).toMatchObject({ openPrice: true, openPriceMinCents: 50 });
    expect(await h.adapter.updateProduct(id, { openPriceMinCents: null, openPrice: false })).toMatchObject({
      openPrice: false,
      openPriceMinCents: null,
      openPriceMaxCents: 9000,
    });
    const listed = await h.adapter.getAllProducts({ q: mark });
    expect(listed.products.find((p) => p.id === id)).toMatchObject({ openPriceMaxCents: 9000 });
  });

  it('refuses a bound below one cent', async () => {
    await expect(h.adapter.createProduct({ name: `${mark} bad`, category: mark, basePrice: 0, openPriceMinCents: 0 })).rejects.toThrow();
  });

  it('puts allow_open_price on registers, off by default', async () => {
    const id = await register();
    expect(await h.adapter.getRegisterById(id)).toMatchObject({ allowOpenPrice: false });
    expect(await h.adapter.updateRegister(id, { allow_open_price: true })).toMatchObject({ allowOpenPrice: true });
  });
});

describe('quick keys', () => {
  it('saves a grid in order, replaces it, and keeps register grids apart', async () => {
    const a = await product('a');
    const b = await product('b');
    const c = await product('c');
    const reg = await register();

    const saved = await h.adapter.replaceQuickKeys(reg, [c, a, b]);
    expect(saved.map((k) => [k.productId, k.position])).toEqual([[c, 0], [a, 1], [b, 2]]);
    expect(saved.every((k) => k.registerId === reg)).toBe(true);

    expect((await h.adapter.replaceQuickKeys(reg, [b])).map((k) => k.productId)).toEqual([b]);
    expect((await h.adapter.listQuickKeys(reg)).map((k) => k.productId)).toEqual([b]);
    expect(await h.adapter.replaceQuickKeys(reg, [])).toEqual([]);
  });

  it('refuses an unknown or malformed product id and keeps the old grid', async () => {
    const a = await product('keep');
    const reg = await register();
    await h.adapter.replaceQuickKeys(reg, [a]);

    await expect(h.adapter.replaceQuickKeys(reg, [a, '11111111-1111-1111-1111-111111111111'])).rejects.toBeInstanceOf(ValidationError);
    await expect(h.adapter.replaceQuickKeys(reg, ['not-a-uuid'])).rejects.toBeInstanceOf(ValidationError);
    expect((await h.adapter.listQuickKeys(reg)).map((k) => k.productId)).toEqual([a]);
  });

  it('cascades when the product is deleted', async () => {
    const a = await product('gone');
    const reg = await register();
    await h.adapter.replaceQuickKeys(reg, [a]);
    await h.adapter.deleteProduct(a);
    expect(await h.adapter.listQuickKeys(reg)).toEqual([]);
  });

  it('reads and writes the store-wide grid with a null register', async () => {
    const before = await h.adapter.listQuickKeys(null);
    const a = await product('shared');
    try {
      const saved = await h.adapter.replaceQuickKeys(null, [a]);
      expect(saved.map((k) => k.productId)).toEqual([a]);
    } finally {
      await h.adapter.replaceQuickKeys(null, before.map((k) => k.productId));
    }
  });
});

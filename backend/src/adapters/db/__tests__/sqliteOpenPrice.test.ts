import { expect, it } from 'vitest';
import { describeSqlite, MAIN_REGISTER, seedProduct, useFreshSqlite } from './sqliteHarness';
import { ValidationError } from '../../../utils/errors';

describeSqlite('open-price products and registers on SQLite', () => {
  const h = useFreshSqlite();

  it('defaults a product to a normal item and round-trips the open-price fields', async () => {
    const { productId } = await seedProduct(h.adapter, 'Plain');
    expect(await h.adapter.getProductById(productId)).toMatchObject({
      openPrice: false,
      openPriceMinCents: null,
      openPriceMaxCents: null,
    });

    const created = await h.adapter.createProduct({
      name: 'Item', category: 'Misc', basePrice: 0, openPrice: true, openPriceMinCents: 50, openPriceMaxCents: 9000,
    });
    expect(created).toMatchObject({ openPrice: true, openPriceMinCents: 50, openPriceMaxCents: 9000 });
    const id = String(created.id);

    // An update that sends no open-price fields leaves them alone; an explicit null clears a bound.
    expect(await h.adapter.updateProduct(id, { name: 'Item 2' })).toMatchObject({ openPrice: true, openPriceMinCents: 50 });
    expect(await h.adapter.updateProduct(id, { openPriceMinCents: null, openPrice: false })).toMatchObject({
      openPrice: false,
      openPriceMinCents: null,
      openPriceMaxCents: 9000,
    });
    expect(await h.adapter.getProductById(id)).toMatchObject({ openPrice: false, openPriceMaxCents: 9000 });
    expect((await h.adapter.getAllProducts({})).products.find((p) => p.id === id)).toMatchObject({ openPriceMaxCents: 9000 });
  });

  it('refuses a bound below one cent', async () => {
    await expect(
      h.adapter.createProduct({ name: 'Bad', category: 'Misc', basePrice: 0, openPriceMinCents: 0 })
    ).rejects.toThrow();
  });

  it('keeps allow_open_price off by default and toggles it', async () => {
    expect(await h.adapter.getRegisterById(MAIN_REGISTER)).toMatchObject({ allowOpenPrice: false });
    expect(await h.adapter.updateRegister(MAIN_REGISTER, { allow_open_price: true })).toMatchObject({ allowOpenPrice: true });
    expect(await h.adapter.updateRegister(MAIN_REGISTER, { name: 'Renamed' })).toMatchObject({ allowOpenPrice: true });
    expect(await h.adapter.updateRegister(MAIN_REGISTER, { allow_open_price: false })).toMatchObject({ allowOpenPrice: false });
  });
});

describeSqlite('quick keys on SQLite', () => {
  const h = useFreshSqlite();

  it('saves a grid in order and replaces it wholesale', async () => {
    const a = (await seedProduct(h.adapter, 'A')).productId;
    const b = (await seedProduct(h.adapter, 'B')).productId;
    const c = (await seedProduct(h.adapter, 'C')).productId;

    const saved = await h.adapter.replaceQuickKeys(null, [c, a, b]);
    expect(saved.map((k) => [k.productId, k.position])).toEqual([[c, 0], [a, 1], [b, 2]]);
    expect(saved.every((k) => k.registerId === null)).toBe(true);

    const reordered = await h.adapter.replaceQuickKeys(null, [b, c]);
    expect(reordered.map((k) => k.productId)).toEqual([b, c]);
    expect((await h.adapter.listQuickKeys(null)).map((k) => k.productId)).toEqual([b, c]);

    expect(await h.adapter.replaceQuickKeys(null, [])).toEqual([]);
  });

  it('keeps each register grid apart from the store-wide one', async () => {
    const a = (await seedProduct(h.adapter, 'A')).productId;
    const b = (await seedProduct(h.adapter, 'B')).productId;
    await h.adapter.replaceQuickKeys(null, [a]);
    await h.adapter.replaceQuickKeys(MAIN_REGISTER, [b, a]);

    expect((await h.adapter.listQuickKeys(null)).map((k) => k.productId)).toEqual([a]);
    expect((await h.adapter.listQuickKeys(MAIN_REGISTER)).map((k) => k.productId)).toEqual([b, a]);
  });

  it('refuses an unknown product and leaves the old grid in place', async () => {
    const a = (await seedProduct(h.adapter, 'A')).productId;
    await h.adapter.replaceQuickKeys(null, [a]);

    await expect(h.adapter.replaceQuickKeys(null, [a, 'no-such-product'])).rejects.toBeInstanceOf(ValidationError);
    expect((await h.adapter.listQuickKeys(null)).map((k) => k.productId)).toEqual([a]);
  });

  it('drops a key when its product is deleted', async () => {
    const a = (await seedProduct(h.adapter, 'A')).productId;
    await h.adapter.replaceQuickKeys(null, [a]);
    await h.adapter.deleteProduct(a);
    expect(await h.adapter.listQuickKeys(null)).toEqual([]);
  });
});

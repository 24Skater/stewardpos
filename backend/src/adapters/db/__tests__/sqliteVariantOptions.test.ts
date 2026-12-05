import { afterEach, beforeEach, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { available, describeSqlite, useFreshSqlite } from './sqliteHarness';

type Row = Record<string, any>;

describeSqlite('variant option sets on SQLite', () => {
  const h = useFreshSqlite();

  it('takes a Flavor option on create, lists it, and updates it', async () => {
    const product = await h.adapter.createProduct({ name: 'Gum', category: 'Candy', basePrice: 2 });
    const pid = String(product.id);

    const mint = (await h.adapter.createVariant(pid, {
      sku: 'GUM-MINT', stock: 4, options: [{ type: 'Flavor', value: 'Mint' }],
    }))!;
    await h.adapter.createVariant(pid, { sku: 'GUM-MANGO', stock: 4, options: [{ type: 'Flavor', value: 'Mango' }] });

    const listed = (await h.adapter.getProductById(pid)) as Row;
    const byId = (id: string) => listed.variants.find((x: Row) => x.id === id);
    expect(byId(String(mint.id)).options).toEqual([{ type: 'Flavor', value: 'Mint', sortOrder: 0 }]);
    expect(listed.variants.map((x: Row) => x.options[0].value).sort()).toEqual(['Mango', 'Mint']);

    const updated = (await h.adapter.updateVariant(pid, String(mint.id), {
      options: [{ type: 'Flavor', value: 'Spearmint' }],
    }))!;
    expect(updated.options).toEqual([{ type: 'Flavor', value: 'Spearmint', sortOrder: 0 }]);
    expect(updated.sku).toBe('GUM-MINT');
  });

  it('mirrors Size/Color options into the legacy columns and vice versa, ordered by sort_order', async () => {
    const created = (await h.adapter.createProduct({
      name: 'Tee', category: 'Apparel', basePrice: 10,
      variants: [
        { size: 'M', options: [{ type: 'Flavor', value: 'Plain' }, { type: 'color', value: 'Red' }], stock: 1 },
      ],
    })) as Row;

    const variant = created.variants[0];
    expect(variant).toMatchObject({ size: 'M', color: 'Red' });
    // Size was written first (legacy field), then Flavor, then Color.
    expect(variant.options.map((o: Row) => o.type)).toEqual(['Size', 'Flavor', 'Color']);
  });

  it('keeps a single variant per type on repeat writes', async () => {
    const product = await h.adapter.createProduct({ name: 'Pen', category: 'Office', basePrice: 1 });
    const v = (await h.adapter.createVariant(String(product.id), { size: 'S' }))!;
    await h.adapter.updateVariant(String(product.id), String(v.id), { size: 'L' });

    const n = h.db.prepare('SELECT COUNT(*) AS c FROM variant_option_values WHERE variant_id = ?').get(v.id) as Row;
    expect(n.c).toBe(1);
  });
});

const MIGRATIONS = path.join(__dirname, '../../../../migrations/sqlite');

function applyMigrations(db: Database.Database, from: number, to: number): void {
  const files = fs
    .readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .filter((f) => {
      const version = parseInt(f.split('_')[0], 10);
      return version >= from && version <= to;
    });
  for (const file of files) db.exec(fs.readFileSync(path.join(MIGRATIONS, file), 'utf8'));
}

describeSqlite('migration 045 (variant options backfill) on SQLite', () => {
  let dir: string;
  let filename: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-opt045-'));
    filename = path.join(dir, 'test.db');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('keeps existing size/color variants selectable and only creates types that are used', async () => {
    if (!available) return;
    const db = new Database(filename);
    db.pragma('foreign_keys = ON');
    applyMigrations(db, 1, 44);

    db.prepare("INSERT INTO products (id, name, category, base_price_cents) VALUES ('p1', 'Tee', 'Apparel', 1000)").run();
    db.prepare("INSERT INTO products (id, name, category, base_price_cents) VALUES ('p2', 'Mug', 'Kitchen', 500)").run();
    const ins = db.prepare('INSERT INTO product_variants (id, product_id, size, color, stock) VALUES (?, ?, ?, ?, 5)');
    ins.run('v1', 'p1', 'S', 'Red');
    ins.run('v2', 'p1', 'L', null);
    ins.run('v3', 'p2', null, 'Blue');
    ins.run('v4', 'p2', null, null);

    applyMigrations(db, 45, 45);
    db.close();

    const { SQLiteAdapter } = await import('../SQLiteAdapter');
    const adapter = new SQLiteAdapter({ filename });
    try {
      const tee = (await adapter.getProductById('p1')) as Row;
      const byId = (p: Row, id: string) => p.variants.find((x: Row) => x.id === id);
      expect(byId(tee, 'v1')).toMatchObject({ size: 'S', color: 'Red' });
      expect(byId(tee, 'v1').options.map((o: Row) => [o.type, o.value])).toEqual([['Size', 'S'], ['Color', 'Red']]);
      expect(byId(tee, 'v2').options.map((o: Row) => o.type)).toEqual(['Size']);

      const mug = (await adapter.getProductById('p2')) as Row;
      expect(byId(mug, 'v3').options.map((o: Row) => [o.type, o.value])).toEqual([['Color', 'Blue']]);
      expect(byId(mug, 'v4').options).toEqual([]);
    } finally {
      adapter.close();
    }
  });
});

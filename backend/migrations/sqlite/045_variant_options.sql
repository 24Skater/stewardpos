-- Counterpart to the Postgres migration of the same number.
CREATE TABLE IF NOT EXISTS variant_option_types (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE (product_id, name)
);

CREATE TABLE IF NOT EXISTS variant_option_values (
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  variant_id TEXT NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
  type_id TEXT NOT NULL REFERENCES variant_option_types(id) ON DELETE CASCADE,
  value TEXT NOT NULL,
  PRIMARY KEY (variant_id, type_id)
);

-- Backfill (idempotent): a Size / Color type only for products that use it, then one value per variant.
INSERT INTO variant_option_types (org_id, product_id, name, sort_order)
SELECT COALESCE(p.org_id, '00000000-0000-0000-0000-000000000001'), v.product_id, 'Size', 0
FROM product_variants v JOIN products p ON p.id = v.product_id
WHERE v.size IS NOT NULL AND v.size <> ''
GROUP BY COALESCE(p.org_id, '00000000-0000-0000-0000-000000000001'), v.product_id
ON CONFLICT (product_id, name) DO NOTHING;

INSERT INTO variant_option_types (org_id, product_id, name, sort_order)
SELECT COALESCE(p.org_id, '00000000-0000-0000-0000-000000000001'), v.product_id, 'Color', 1
FROM product_variants v JOIN products p ON p.id = v.product_id
WHERE v.color IS NOT NULL AND v.color <> ''
GROUP BY COALESCE(p.org_id, '00000000-0000-0000-0000-000000000001'), v.product_id
ON CONFLICT (product_id, name) DO NOTHING;

INSERT INTO variant_option_values (org_id, variant_id, type_id, value)
SELECT t.org_id, v.id, t.id, v.size
FROM product_variants v JOIN variant_option_types t ON t.product_id = v.product_id AND t.name = 'Size'
WHERE v.size IS NOT NULL AND v.size <> ''
ON CONFLICT (variant_id, type_id) DO NOTHING;

INSERT INTO variant_option_values (org_id, variant_id, type_id, value)
SELECT t.org_id, v.id, t.id, v.color
FROM product_variants v JOIN variant_option_types t ON t.product_id = v.product_id AND t.name = 'Color'
WHERE v.color IS NOT NULL AND v.color <> ''
ON CONFLICT (variant_id, type_id) DO NOTHING;

INSERT INTO schema_migrations (version, name) VALUES (45, '045_variant_options');

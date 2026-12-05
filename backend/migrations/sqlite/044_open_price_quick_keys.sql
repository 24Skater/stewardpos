-- Counterpart to the Postgres migration of the same number.
ALTER TABLE registers ADD COLUMN allow_open_price INTEGER NOT NULL DEFAULT 0;

ALTER TABLE products ADD COLUMN open_price INTEGER NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN open_price_min_cents INTEGER CHECK (open_price_min_cents IS NULL OR open_price_min_cents >= 1);
ALTER TABLE products ADD COLUMN open_price_max_cents INTEGER CHECK (open_price_max_cents IS NULL OR open_price_max_cents >= 1);

CREATE TABLE IF NOT EXISTS quick_keys (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  register_id TEXT REFERENCES registers(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_quick_keys_register ON quick_keys(register_id, position);

INSERT INTO schema_migrations (version, name) VALUES (44, '044_open_price_quick_keys');

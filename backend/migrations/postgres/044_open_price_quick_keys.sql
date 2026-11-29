-- T-17: open-price items on registers an admin marks for it, and a quick-key favorites grid.
-- A NULL bound on a product means "use the store default" (settings.config openPriceMinCents/MaxCents).
ALTER TABLE registers ADD COLUMN IF NOT EXISTS allow_open_price BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE products ADD COLUMN IF NOT EXISTS open_price BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE products ADD COLUMN IF NOT EXISTS open_price_min_cents BIGINT CHECK (open_price_min_cents IS NULL OR open_price_min_cents >= 1);
ALTER TABLE products ADD COLUMN IF NOT EXISTS open_price_max_cents BIGINT CHECK (open_price_max_cents IS NULL OR open_price_max_cents >= 1);

-- register_id NULL is the store-wide grid; a register with its own keys uses those instead.
CREATE TABLE IF NOT EXISTS quick_keys (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  register_id UUID REFERENCES registers(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_quick_keys_register ON quick_keys(register_id, position);

INSERT INTO schema_migrations (version, name) VALUES (44, '044_open_price_quick_keys')
ON CONFLICT (version) DO NOTHING;

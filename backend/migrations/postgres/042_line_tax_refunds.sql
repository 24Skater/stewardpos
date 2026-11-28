-- T-13: refunds reverse the tax and tip that were actually charged.
-- order_items.tax_cents / tax_detail snapshot each line's tax at the sale (NULL on orders sold before this).
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS tax_cents BIGINT;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS tax_detail JSONB;
-- A return writes negative order_tax_lines rows tagged with its id; sale rows keep return_id NULL.
ALTER TABLE order_tax_lines ADD COLUMN IF NOT EXISTS return_id UUID REFERENCES returns(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_order_tax_lines_return ON order_tax_lines(return_id);
ALTER TABLE returns ADD COLUMN IF NOT EXISTS tip_cents BIGINT NOT NULL DEFAULT 0;

INSERT INTO schema_migrations (version, name) VALUES (42, '042_line_tax_refunds')
ON CONFLICT (version) DO NOTHING;

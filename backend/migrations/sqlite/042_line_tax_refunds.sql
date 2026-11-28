-- Counterpart to the Postgres migration of the same number.
ALTER TABLE order_items ADD COLUMN tax_cents INTEGER;
ALTER TABLE order_items ADD COLUMN tax_detail TEXT;
ALTER TABLE order_tax_lines ADD COLUMN return_id TEXT REFERENCES returns(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_order_tax_lines_return ON order_tax_lines(return_id);
ALTER TABLE returns ADD COLUMN tip_cents INTEGER NOT NULL DEFAULT 0;

INSERT INTO schema_migrations (version, name) VALUES (42, '042_line_tax_refunds');

-- Counterpart to the Postgres migration of the same number.
CREATE TABLE IF NOT EXISTS order_tax_lines (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  rate_id TEXT REFERENCES tax_rates(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  rate_bps INTEGER NOT NULL,
  taxable_cents INTEGER NOT NULL,
  tax_cents INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_order_tax_lines_order ON order_tax_lines(order_id);

INSERT INTO schema_migrations (version, name) VALUES (39, '039_order_tax_lines');

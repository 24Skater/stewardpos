-- T-11: per-rate tax breakdown of an order. name and rate_bps are snapshots, so later rate edits
-- never rewrite history; rate_id is NULL for the legacy single settings rate.
CREATE TABLE IF NOT EXISTS order_tax_lines (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  rate_id UUID REFERENCES tax_rates(id) ON DELETE SET NULL,
  name VARCHAR(100) NOT NULL,
  rate_bps INTEGER NOT NULL,
  taxable_cents BIGINT NOT NULL,
  tax_cents BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_order_tax_lines_order ON order_tax_lines(order_id);

INSERT INTO schema_migrations (version, name) VALUES (39, '039_order_tax_lines')
ON CONFLICT (version) DO NOTHING;

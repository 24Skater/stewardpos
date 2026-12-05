-- Counterpart to the Postgres migration of the same number.
CREATE TABLE IF NOT EXISTS tax_jurisdictions (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  name TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tax_rates (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  jurisdiction_id TEXT NOT NULL REFERENCES tax_jurisdictions(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  rate_bps INTEGER NOT NULL CHECK (rate_bps >= 0 AND rate_bps <= 10000),
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS tax_classes (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('taxable', 'exempt', 'rates'))
);

CREATE TABLE IF NOT EXISTS tax_class_rates (
  class_id TEXT NOT NULL REFERENCES tax_classes(id) ON DELETE CASCADE,
  rate_id TEXT NOT NULL REFERENCES tax_rates(id) ON DELETE CASCADE,
  PRIMARY KEY (class_id, rate_id)
);

ALTER TABLE products ADD COLUMN tax_class_id TEXT REFERENCES tax_classes(id) ON DELETE SET NULL;

ALTER TABLE settings ADD COLUMN tax_mode TEXT NOT NULL DEFAULT 'exclusive' CHECK (tax_mode IN ('exclusive', 'inclusive'));
-- 'order' because repriceOrder rounds once on the whole order today.
ALTER TABLE settings ADD COLUMN tax_rounding TEXT NOT NULL DEFAULT 'order' CHECK (tax_rounding IN ('line', 'order'));
ALTER TABLE settings ADD COLUMN tax_default_taxable INTEGER NOT NULL DEFAULT 1;

-- Today's single rate becomes one rate in one class, so no total changes.
INSERT INTO tax_jurisdictions (id, name)
SELECT '00000000-0000-0000-0000-0000000000a1', 'Default' FROM settings WHERE tax_rate_default > 0 LIMIT 1;
INSERT INTO tax_rates (id, jurisdiction_id, name, rate_bps)
SELECT '00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000a1', 'Default', CAST(round(tax_rate_default * 10000) AS INTEGER)
FROM settings WHERE tax_rate_default > 0 LIMIT 1;
INSERT INTO tax_classes (id, name, kind)
SELECT '00000000-0000-0000-0000-0000000000a3', 'Standard', 'rates' FROM tax_rates WHERE id = '00000000-0000-0000-0000-0000000000a2';
INSERT INTO tax_class_rates (class_id, rate_id)
SELECT '00000000-0000-0000-0000-0000000000a3', id FROM tax_rates WHERE id = '00000000-0000-0000-0000-0000000000a2';

INSERT INTO schema_migrations (version, name) VALUES (38, '038_tax_engine');

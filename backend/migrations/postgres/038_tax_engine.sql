-- T-10: tax data model. Rates are basis points (8.25% = 825). Applying them is T-11; until then
-- settings.tax_rate_default still drives totals, so nothing a customer pays changes.
CREATE TABLE IF NOT EXISTS tax_jurisdictions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  name VARCHAR(100) NOT NULL
);

CREATE TABLE IF NOT EXISTS tax_rates (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  jurisdiction_id UUID NOT NULL REFERENCES tax_jurisdictions(id) ON DELETE CASCADE,
  name VARCHAR(100) NOT NULL,
  rate_bps INTEGER NOT NULL CHECK (rate_bps >= 0 AND rate_bps <= 10000),
  active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS tax_classes (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  name VARCHAR(100) NOT NULL,
  kind VARCHAR(10) NOT NULL CHECK (kind IN ('taxable', 'exempt', 'rates'))
);

CREATE TABLE IF NOT EXISTS tax_class_rates (
  class_id UUID NOT NULL REFERENCES tax_classes(id) ON DELETE CASCADE,
  rate_id UUID NOT NULL REFERENCES tax_rates(id) ON DELETE CASCADE,
  PRIMARY KEY (class_id, rate_id)
);

ALTER TABLE products ADD COLUMN IF NOT EXISTS tax_class_id UUID REFERENCES tax_classes(id) ON DELETE SET NULL;

ALTER TABLE settings ADD COLUMN IF NOT EXISTS tax_mode VARCHAR(10) NOT NULL DEFAULT 'exclusive'
  CHECK (tax_mode IN ('exclusive', 'inclusive'));
-- 'order' because repriceOrder rounds once on the whole order today.
ALTER TABLE settings ADD COLUMN IF NOT EXISTS tax_rounding VARCHAR(10) NOT NULL DEFAULT 'order'
  CHECK (tax_rounding IN ('line', 'order'));
ALTER TABLE settings ADD COLUMN IF NOT EXISTS tax_default_taxable BOOLEAN NOT NULL DEFAULT TRUE;

-- Today's single rate becomes one rate in one class, so no total changes.
WITH s AS (
  SELECT round(tax_rate_default * 10000)::int AS bps FROM settings WHERE tax_rate_default > 0 LIMIT 1
), j AS (
  INSERT INTO tax_jurisdictions (name) SELECT 'Default' FROM s RETURNING id
), r AS (
  INSERT INTO tax_rates (jurisdiction_id, name, rate_bps) SELECT j.id, 'Default', s.bps FROM j, s RETURNING id
), c AS (
  INSERT INTO tax_classes (name, kind) SELECT 'Standard', 'rates' FROM r RETURNING id
)
INSERT INTO tax_class_rates (class_id, rate_id) SELECT c.id, r.id FROM c, r;

INSERT INTO schema_migrations (version, name) VALUES (38, '038_tax_engine')
ON CONFLICT (version) DO NOTHING;

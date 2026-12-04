-- Counterpart to Postgres 075 (T-68): the tender_types table, the payment columns that point at it, and the
-- Zelle seed for the one default org. SQLite has no row-level security.
CREATE TABLE tender_types (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  enabled INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  reference_mode TEXT NOT NULL DEFAULT 'none' CHECK (reference_mode IN ('none', 'optional', 'required')),
  reference_label TEXT
);
CREATE UNIQUE INDEX uq_tender_types_org_name ON tender_types (org_id, lower(name));

ALTER TABLE payments ADD COLUMN tender_type_id TEXT REFERENCES tender_types(id);
ALTER TABLE payments ADD COLUMN tender_name TEXT;
CREATE INDEX idx_payments_tender_type ON payments (tender_type_id) WHERE tender_type_id IS NOT NULL;

INSERT INTO tender_types (name, enabled, sort_order, reference_mode, reference_label)
VALUES ('Zelle', 0, 0, 'optional', 'Confirmation #');

INSERT INTO schema_migrations (version, name) VALUES (72, '072_tender_types');

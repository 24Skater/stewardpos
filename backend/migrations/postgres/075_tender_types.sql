-- T-68: configurable tenders. A shop adds its own manual payment types (Venmo, Cash App, checks) and may ask the
-- cashier for a reference (a confirmation or check number). A sale records one as method 'custom' with the type's
-- id and a snapshot of its name, so a rename or a disable never relabels an old sale. Names are unique per org,
-- case-insensitively. A Zelle type (reference optional) is seeded off for every org: the register's own Zelle
-- button, driven by the old Zelle switch in settings, keeps working untouched, and an org that wants confirmation
-- numbers turns this type on and that switch off.
CREATE TABLE tender_types (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT current_setting('app.org_id')::uuid REFERENCES organizations(id),
  name VARCHAR(40) NOT NULL CHECK (length(btrim(name)) > 0),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  reference_mode VARCHAR(10) NOT NULL DEFAULT 'none' CHECK (reference_mode IN ('none', 'optional', 'required')),
  reference_label VARCHAR(40)
);
CREATE UNIQUE INDEX uq_tender_types_org_name ON tender_types (org_id, lower(name));

ALTER TABLE tender_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE tender_types FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tender_types FOR ALL
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

ALTER TABLE payments ADD COLUMN tender_type_id UUID REFERENCES tender_types(id);
ALTER TABLE payments ADD COLUMN tender_name VARCHAR(40);
CREATE INDEX idx_payments_tender_type ON payments (tender_type_id) WHERE tender_type_id IS NOT NULL;

-- The migrator connects as the owner, which bypasses row-level security, so one statement seeds every org.
INSERT INTO tender_types (org_id, name, enabled, sort_order, reference_mode, reference_label)
SELECT o.id, 'Zelle', FALSE, 0, 'optional', 'Confirmation #' FROM organizations o;

INSERT INTO schema_migrations (version, name) VALUES (75, '075_tender_types')
ON CONFLICT (version) DO NOTHING;

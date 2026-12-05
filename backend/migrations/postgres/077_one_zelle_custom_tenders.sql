-- T-71: one Zelle, and shop-defined payment types wherever money is taken.
-- 1. invoice_payments (invoice payments and manual membership payments) can carry a custom payment type, like payments.
-- 2. tender_types gains cashier_note (a line shown beside the type's button, replacing the old Zelle destination
--    text) and legacy_method (the built-in method a type took over, so reports fold old 'zelle' payments into it).
-- 3. The old Zelle switch in settings becomes the Zelle payment type: an org with the switch on gets that type
--    enabled (created if missing), its accounting mapping for the legacy 'zelle' tender is copied to the type's
--    source unless the type already has one, and the old switch is turned off. The old destination text becomes the
--    Zelle type's note (when it has none), for orgs with the switch on or off, and is then removed from settings.
--    Running it again finds no switch on and no destination, so it changes nothing.
ALTER TABLE invoice_payments DROP CONSTRAINT IF EXISTS invoice_payments_method_check;
ALTER TABLE invoice_payments ADD CONSTRAINT invoice_payments_method_check CHECK (method IN ('cash', 'card', 'zelle', 'other', 'custom'));
ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS tender_type_id UUID REFERENCES tender_types(id);
ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS tender_name VARCHAR(40);
CREATE INDEX IF NOT EXISTS idx_invoice_payments_tender_type ON invoice_payments (tender_type_id) WHERE tender_type_id IS NOT NULL;

ALTER TABLE tender_types ADD COLUMN IF NOT EXISTS cashier_note VARCHAR(80);
ALTER TABLE tender_types ADD COLUMN IF NOT EXISTS legacy_method VARCHAR(20);
CREATE UNIQUE INDEX IF NOT EXISTS uq_tender_types_org_legacy ON tender_types (org_id, legacy_method) WHERE legacy_method IS NOT NULL;

-- The migrator connects as the owner, which bypasses row-level security, so these statements span every org.
UPDATE tender_types SET legacy_method = 'zelle' WHERE lower(name) = 'zelle' AND legacy_method IS NULL;

UPDATE tender_types t SET enabled = TRUE
FROM settings s
WHERE s.org_id = t.org_id AND lower(t.name) = 'zelle' AND s.config #>> '{paymentMethods,zelle,enabled}' = 'true';

INSERT INTO tender_types (org_id, name, enabled, sort_order, reference_mode, reference_label, legacy_method)
SELECT s.org_id, 'Zelle', TRUE, 0, 'optional', 'Confirmation #', 'zelle'
FROM settings s
WHERE s.config #>> '{paymentMethods,zelle,enabled}' = 'true'
  AND NOT EXISTS (SELECT 1 FROM tender_types t WHERE t.org_id = s.org_id AND lower(t.name) = 'zelle');

INSERT INTO account_mappings (org_id, source_kind, source_id, account_ref)
SELECT m.org_id, 'tender', 'custom:' || t.id, m.account_ref
FROM account_mappings m
JOIN settings s ON s.org_id = m.org_id AND s.config #>> '{paymentMethods,zelle,enabled}' = 'true'
JOIN tender_types t ON t.org_id = m.org_id AND lower(t.name) = 'zelle'
WHERE m.source_kind = 'tender' AND m.source_id = 'zelle'
ON CONFLICT (org_id, source_kind, source_id) DO NOTHING;

UPDATE tender_types t SET cashier_note = NULLIF(left(btrim(s.config #>> '{paymentMethods,zelle,destination}'), 80), '')
FROM settings s
WHERE s.org_id = t.org_id AND t.legacy_method = 'zelle' AND t.cashier_note IS NULL;

UPDATE settings s SET config = s.config #- '{paymentMethods,zelle,destination}'
WHERE s.config #> '{paymentMethods,zelle,destination}' IS NOT NULL
  AND EXISTS (SELECT 1 FROM tender_types t WHERE t.org_id = s.org_id AND t.legacy_method = 'zelle');

UPDATE settings SET config = jsonb_set(config, '{paymentMethods,zelle,enabled}', 'false')
WHERE config #>> '{paymentMethods,zelle,enabled}' = 'true';

INSERT INTO schema_migrations (version, name) VALUES (77, '077_one_zelle_custom_tenders')
ON CONFLICT (version) DO NOTHING;

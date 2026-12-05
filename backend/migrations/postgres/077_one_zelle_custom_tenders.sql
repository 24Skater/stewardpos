-- T-71: one Zelle, and shop-defined payment types wherever money is taken.
-- 1. invoice_payments (invoice payments and manual membership payments) can carry a custom payment type, like payments.
-- 2. The old Zelle switch in settings becomes the Zelle payment type: an org with the switch on gets that type
--    enabled (created if missing), its accounting mapping for the legacy 'zelle' tender is copied to the type's
--    source unless the type already has one, and the old switch is turned off. The destination text stays in
--    settings.config, unused. Running it again finds no switch on, so it changes nothing.
ALTER TABLE invoice_payments DROP CONSTRAINT IF EXISTS invoice_payments_method_check;
ALTER TABLE invoice_payments ADD CONSTRAINT invoice_payments_method_check CHECK (method IN ('cash', 'card', 'zelle', 'other', 'custom'));
ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS tender_type_id UUID REFERENCES tender_types(id);
ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS tender_name VARCHAR(40);
CREATE INDEX IF NOT EXISTS idx_invoice_payments_tender_type ON invoice_payments (tender_type_id) WHERE tender_type_id IS NOT NULL;

-- The migrator connects as the owner, which bypasses row-level security, so these statements span every org.
UPDATE tender_types t SET enabled = TRUE
FROM settings s
WHERE s.org_id = t.org_id AND lower(t.name) = 'zelle' AND s.config #>> '{paymentMethods,zelle,enabled}' = 'true';

INSERT INTO tender_types (org_id, name, enabled, sort_order, reference_mode, reference_label)
SELECT s.org_id, 'Zelle', TRUE, 0, 'optional', 'Confirmation #'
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

UPDATE settings SET config = jsonb_set(config, '{paymentMethods,zelle,enabled}', 'false')
WHERE config #>> '{paymentMethods,zelle,enabled}' = 'true';

INSERT INTO schema_migrations (version, name) VALUES (77, '077_one_zelle_custom_tenders')
ON CONFLICT (version) DO NOTHING;

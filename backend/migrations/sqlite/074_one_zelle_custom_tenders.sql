-- Counterpart to Postgres 077 (T-71). SQLite cannot widen a CHECK in place, so invoice_payments is rebuilt with
-- 'custom' allowed and the tender type columns; then the old Zelle switch becomes the Zelle payment type.
ALTER TABLE tender_types ADD COLUMN cashier_note TEXT CHECK (cashier_note IS NULL OR length(cashier_note) <= 80);
ALTER TABLE tender_types ADD COLUMN legacy_method TEXT;
CREATE UNIQUE INDEX uq_tender_types_org_legacy ON tender_types (org_id, legacy_method) WHERE legacy_method IS NOT NULL;

CREATE TABLE invoice_payments_new (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  method TEXT NOT NULL CHECK (method IN ('cash', 'card', 'zelle', 'other', 'custom')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  reference TEXT,
  order_id TEXT REFERENCES orders(id) ON DELETE SET NULL,
  register_id TEXT REFERENCES registers(id) ON DELETE SET NULL,
  drawer_session_id TEXT REFERENCES cash_drawer_sessions(id) ON DELETE SET NULL,
  recorded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  tender_type_id TEXT REFERENCES tender_types(id),
  tender_name TEXT
);
INSERT INTO invoice_payments_new (id, org_id, invoice_id, method, amount_cents, reference, order_id, register_id, drawer_session_id, recorded_by, created_at)
  SELECT id, org_id, invoice_id, method, amount_cents, reference, order_id, register_id, drawer_session_id, recorded_by, created_at FROM invoice_payments;
DROP TABLE invoice_payments;
ALTER TABLE invoice_payments_new RENAME TO invoice_payments;
CREATE INDEX idx_invoice_payments_invoice ON invoice_payments (invoice_id);
CREATE INDEX idx_invoice_payments_drawer ON invoice_payments (drawer_session_id) WHERE drawer_session_id IS NOT NULL;
CREATE INDEX idx_invoice_payments_tender_type ON invoice_payments (tender_type_id) WHERE tender_type_id IS NOT NULL;

-- SQLite is one shop: the settings row is id 1 and every payment type belongs to the default org.
UPDATE tender_types SET legacy_method = 'zelle' WHERE lower(name) = 'zelle' AND legacy_method IS NULL;

UPDATE tender_types SET enabled = 1
WHERE lower(name) = 'zelle'
  AND EXISTS (SELECT 1 FROM settings WHERE id = 1 AND json_valid(config) AND json_extract(config, '$.paymentMethods.zelle.enabled') = 1);

INSERT INTO tender_types (name, enabled, sort_order, reference_mode, reference_label, legacy_method)
SELECT 'Zelle', 1, 0, 'optional', 'Confirmation #', 'zelle'
WHERE EXISTS (SELECT 1 FROM settings WHERE id = 1 AND json_valid(config) AND json_extract(config, '$.paymentMethods.zelle.enabled') = 1)
  AND NOT EXISTS (SELECT 1 FROM tender_types WHERE lower(name) = 'zelle');

INSERT INTO account_mappings (org_id, source_kind, source_id, account_ref)
SELECT m.org_id, 'tender', 'custom:' || t.id, m.account_ref
FROM account_mappings m
JOIN tender_types t ON t.org_id = m.org_id AND lower(t.name) = 'zelle'
WHERE m.source_kind = 'tender' AND m.source_id = 'zelle'
  AND EXISTS (SELECT 1 FROM settings WHERE id = 1 AND json_valid(config) AND json_extract(config, '$.paymentMethods.zelle.enabled') = 1)
ON CONFLICT (org_id, source_kind, source_id) DO NOTHING;

UPDATE tender_types SET cashier_note = NULLIF(substr(trim(
    (SELECT json_extract(config, '$.paymentMethods.zelle.destination') FROM settings WHERE id = 1 AND json_valid(config)), ' '), 1, 80), '')
WHERE legacy_method = 'zelle' AND cashier_note IS NULL;

UPDATE settings SET config = json_remove(config, '$.paymentMethods.zelle.destination')
WHERE id = 1 AND json_valid(config) AND json_type(config, '$.paymentMethods.zelle.destination') IS NOT NULL
  AND EXISTS (SELECT 1 FROM tender_types WHERE legacy_method = 'zelle');

UPDATE settings SET config = json_set(config, '$.paymentMethods.zelle.enabled', json('false'))
WHERE id = 1 AND json_valid(config) AND json_extract(config, '$.paymentMethods.zelle.enabled') = 1;

INSERT INTO schema_migrations (version, name) VALUES (74, '074_one_zelle_custom_tenders');

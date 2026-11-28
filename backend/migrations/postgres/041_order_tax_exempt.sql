-- T-12: a tax-exempt sale keeps the certificate it was rung under; a customer can carry a default.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS tax_exempt_certificate VARCHAR(100);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS tax_exempt_reason TEXT;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS tax_exempt_certificate VARCHAR(100);

INSERT INTO schema_migrations (version, name) VALUES (41, '041_order_tax_exempt')
ON CONFLICT (version) DO NOTHING;

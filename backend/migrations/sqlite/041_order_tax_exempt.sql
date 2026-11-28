-- Counterpart to the Postgres migration of the same number.
ALTER TABLE orders ADD COLUMN tax_exempt_certificate TEXT;
ALTER TABLE orders ADD COLUMN tax_exempt_reason TEXT;
ALTER TABLE customers ADD COLUMN tax_exempt_certificate TEXT;

INSERT INTO schema_migrations (version, name) VALUES (41, '041_order_tax_exempt');

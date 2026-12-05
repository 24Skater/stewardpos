-- Counterpart to the Postgres migration of the same number (T-69).
ALTER TABLE orders ADD COLUMN donation_cents INTEGER NOT NULL DEFAULT 0;

INSERT INTO schema_migrations (version, name) VALUES (71, '071_donations');

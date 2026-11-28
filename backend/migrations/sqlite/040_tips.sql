-- Counterpart to the Postgres migration of the same number.
ALTER TABLE orders ADD COLUMN tip_cents INTEGER NOT NULL DEFAULT 0;

INSERT INTO schema_migrations (version, name) VALUES (40, '040_tips');

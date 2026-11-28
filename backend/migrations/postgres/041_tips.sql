-- T-14: tip on an order. total_cents includes the tip; reports subtract it to get net sales.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS tip_cents BIGINT NOT NULL DEFAULT 0;

INSERT INTO schema_migrations (version, name) VALUES (41, '041_tips')
ON CONFLICT (version) DO NOTHING;

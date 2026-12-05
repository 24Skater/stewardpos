-- T-69: a donation added at checkout. total_cents includes it; reports subtract it (as they do gift cards
-- sold and tips) because a gift is not sales revenue. The line itself is an order_items row on a sentinel product id.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS donation_cents BIGINT NOT NULL DEFAULT 0;

INSERT INTO schema_migrations (version, name) VALUES (74, '074_donations')
ON CONFLICT (version) DO NOTHING;

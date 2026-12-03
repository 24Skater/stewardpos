-- T-61: cancelling a pickup order. cancel_claimed_at (epoch ms) is the claim the one request that is
-- cancelling holds while it refunds; a second cancel finds it set and backs off, and a claim older than
-- the stale window (a crashed request) may be taken over. Payment is refused while it is set.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancel_claimed_at BIGINT;

INSERT INTO schema_migrations (version, name) VALUES (69, '069_pickup_cancel')
ON CONFLICT (version) DO NOTHING;

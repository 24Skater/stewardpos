-- Counterpart to the Postgres migration of the same purpose (069): the cancel claim, epoch ms.
ALTER TABLE orders ADD COLUMN cancel_claimed_at INTEGER;

INSERT INTO schema_migrations (version, name) VALUES (67, '067_pickup_cancel');

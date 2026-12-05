-- T-42: sales rung up offline and sent when the till reconnects. See the Postgres file.
ALTER TABLE orders ADD COLUMN idempotency_key TEXT;
ALTER TABLE orders ADD COLUMN offline_created_at INTEGER;
ALTER TABLE orders ADD COLUMN offline_price_diff_cents INTEGER;

CREATE UNIQUE INDEX IF NOT EXISTS uq_orders_idempotency
  ON orders (org_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

INSERT INTO schema_migrations (version, name) VALUES (68, '068_offline_sales');

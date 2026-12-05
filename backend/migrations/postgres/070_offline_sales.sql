-- T-42: sales rung up offline and sent when the till reconnects.
-- idempotency_key is the till's client UUID; (org_id, idempotency_key) is unique so a replayed sale
-- returns the first order even when two copies arrive at once. The partial index leaves ordinary sales alone.
-- offline_created_at is when the cashier rang it (epoch ms). offline_price_diff_cents is the server's
-- repriced total minus the total the cashier was shown; NULL when the sale was not offline or no total was shown.
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS offline_created_at BIGINT,
  ADD COLUMN IF NOT EXISTS offline_price_diff_cents BIGINT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_orders_idempotency
  ON orders (org_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_orders_offline_diff
  ON orders (org_id) WHERE offline_price_diff_cents IS NOT NULL AND offline_price_diff_cents <> 0;

INSERT INTO schema_migrations (version, name) VALUES (70, '070_offline_sales')
ON CONFLICT (version) DO NOTHING;

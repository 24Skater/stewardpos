-- T-33: orders that arrive from outside the store (web shop, delivery apps) for pickup.
-- See the Postgres file; `paid` and `price_mismatch` are 0/1 here.
ALTER TABLE orders ADD COLUMN external_source TEXT;
ALTER TABLE orders ADD COLUMN external_id TEXT;
ALTER TABLE orders ADD COLUMN customer_name TEXT;
ALTER TABLE orders ADD COLUMN fulfillment_status TEXT
  CHECK (fulfillment_status IN ('SUBMITTED', 'CONFIRMED', 'READY', 'AWAITING_PICKUP', 'PICKED_UP', 'COMPLETED', 'CANCELED', 'REFUNDED'));
ALTER TABLE orders ADD COLUMN pickup_code TEXT;
ALTER TABLE orders ADD COLUMN paid INTEGER NOT NULL DEFAULT 1;
ALTER TABLE orders ADD COLUMN external_paid_cents INTEGER;
ALTER TABLE orders ADD COLUMN price_mismatch INTEGER NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX IF NOT EXISTS uq_orders_external
  ON orders (org_id, external_source, external_id)
  WHERE external_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_orders_pickup_code ON orders (pickup_code) WHERE pickup_code IS NOT NULL;

INSERT INTO schema_migrations (version, name) VALUES (55, '055_inbound_orders');

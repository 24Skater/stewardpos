-- T-33: orders that arrive from outside the store (web shop, delivery apps) for pickup.
-- (org_id, external_source, external_id) is unique so a retried request cannot create a second order
-- even when two arrive at once; the partial index leaves in-store orders (no external id) alone.
-- `paid` is false for pay-at-pickup. external_paid_cents is what the sender says it already charged,
-- kept apart from total_cents (the server's own price); price_mismatch is set when they differ.
-- fulfillment_status stays NULL for in-store sales.
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS external_source TEXT,
  ADD COLUMN IF NOT EXISTS external_id TEXT,
  ADD COLUMN IF NOT EXISTS customer_name TEXT,
  ADD COLUMN IF NOT EXISTS fulfillment_status TEXT
    CHECK (fulfillment_status IN ('SUBMITTED', 'CONFIRMED', 'READY', 'AWAITING_PICKUP', 'PICKED_UP', 'COMPLETED', 'CANCELED', 'REFUNDED')),
  ADD COLUMN IF NOT EXISTS pickup_code TEXT,
  ADD COLUMN IF NOT EXISTS paid BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS external_paid_cents BIGINT,
  ADD COLUMN IF NOT EXISTS price_mismatch BOOLEAN NOT NULL DEFAULT FALSE;

CREATE UNIQUE INDEX IF NOT EXISTS uq_orders_external
  ON orders (org_id, external_source, external_id)
  WHERE external_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_orders_pickup_code ON orders (pickup_code) WHERE pickup_code IS NOT NULL;

INSERT INTO schema_migrations (version, name) VALUES (55, '055_inbound_orders')
ON CONFLICT (version) DO NOTHING;

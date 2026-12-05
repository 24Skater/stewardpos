-- Counterpart to the Postgres migration of the same number.
ALTER TABLE customers ADD COLUMN external_loyalty_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_loyalty_transactions_order_once
  ON loyalty_transactions (order_id, transaction_type)
  WHERE order_id IS NOT NULL AND transaction_type IN ('earn', 'redeem');

CREATE INDEX IF NOT EXISTS idx_loyalty_transactions_order ON loyalty_transactions (order_id);

INSERT INTO schema_migrations (version, name) VALUES (50, '050_loyalty');

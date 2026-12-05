-- T-26: loyalty port. The ledger tables (loyalty_programs, customer_loyalty, loyalty_transactions)
-- come from migration 004 and are cents-based since 037; this adds only what the port needs.
--
-- external_loyalty_id: the customer's id in an outside loyalty system (provider 'external'). Stored,
-- never interpreted; the external adapter writes no points.
ALTER TABLE customers ADD COLUMN IF NOT EXISTS external_loyalty_id VARCHAR(255);

-- A sale earns once and redeems once, so a retry cannot double-post. Adjustments (returns, expiry)
-- are many per order and are outside this index.
CREATE UNIQUE INDEX IF NOT EXISTS idx_loyalty_transactions_order_once
  ON loyalty_transactions (order_id, transaction_type)
  WHERE order_id IS NOT NULL AND transaction_type IN ('earn', 'redeem');

CREATE INDEX IF NOT EXISTS idx_loyalty_transactions_order ON loyalty_transactions (order_id);

INSERT INTO schema_migrations (version, name) VALUES (50, '050_loyalty')
ON CONFLICT (version) DO NOTHING;

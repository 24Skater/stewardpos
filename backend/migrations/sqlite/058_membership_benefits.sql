-- Counterpart to the Postgres migration of the same purpose (060).
CREATE TABLE membership_benefit_usage (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  period_start TEXT NOT NULL,
  product_id TEXT NOT NULL,
  qty INTEGER NOT NULL CHECK (qty >= 0),
  UNIQUE (org_id, subscription_id, period_start, product_id)
);

CREATE TABLE membership_credit_ledger (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('grant', 'spend')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents <> 0),
  period_start TEXT,
  order_id TEXT REFERENCES orders(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000)
);
CREATE INDEX idx_membership_credit_ledger_sub ON membership_credit_ledger (org_id, subscription_id);
CREATE UNIQUE INDEX membership_credit_grant_period ON membership_credit_ledger (org_id, subscription_id, period_start) WHERE kind = 'grant';

INSERT INTO schema_migrations (version, name) VALUES (58, '058_membership_benefits');

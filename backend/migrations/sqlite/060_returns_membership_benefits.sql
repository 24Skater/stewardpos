-- Counterpart to the Postgres migration of the same purpose (062). SQLite cannot widen a CHECK in
-- place, so the ledger is rebuilt with the 'refund' kind and the return link.
ALTER TABLE orders ADD COLUMN membership_use TEXT;
ALTER TABLE returns ADD COLUMN benefits_restored TEXT;

CREATE TABLE membership_credit_ledger_new (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('grant', 'spend', 'refund')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents <> 0),
  period_start TEXT,
  order_id TEXT REFERENCES orders(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  return_id TEXT REFERENCES returns(id) ON DELETE SET NULL
);
INSERT INTO membership_credit_ledger_new (id, org_id, subscription_id, kind, amount_cents, period_start, order_id, created_at)
  SELECT id, org_id, subscription_id, kind, amount_cents, period_start, order_id, created_at FROM membership_credit_ledger;
DROP TABLE membership_credit_ledger;
ALTER TABLE membership_credit_ledger_new RENAME TO membership_credit_ledger;
CREATE INDEX idx_membership_credit_ledger_sub ON membership_credit_ledger (org_id, subscription_id);
CREATE UNIQUE INDEX membership_credit_grant_period ON membership_credit_ledger (org_id, subscription_id, period_start) WHERE kind = 'grant';
CREATE UNIQUE INDEX membership_credit_refund_return ON membership_credit_ledger (org_id, return_id) WHERE kind = 'refund';

INSERT INTO schema_migrations (version, name) VALUES (60, '060_returns_membership_benefits');

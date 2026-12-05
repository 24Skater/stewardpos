-- Counterpart to the Postgres migration of the same purpose (076, T-70).
CREATE TABLE campaigns (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  name TEXT NOT NULL,
  starts_on TEXT,
  ends_on TEXT,
  goal_cents INTEGER CHECK (goal_cents IS NULL OR goal_cents > 0),
  active INTEGER NOT NULL DEFAULT 1,
  external_source TEXT,
  external_id TEXT,
  created_at INTEGER NOT NULL,
  CHECK (starts_on IS NULL OR ends_on IS NULL OR ends_on >= starts_on),
  UNIQUE (org_id, external_source, external_id)
);
CREATE UNIQUE INDEX campaigns_name ON campaigns (org_id, lower(name));

ALTER TABLE orders ADD COLUMN campaign_id TEXT REFERENCES campaigns(id);
CREATE INDEX idx_orders_campaign ON orders (campaign_id) WHERE campaign_id IS NOT NULL;
ALTER TABLE registers ADD COLUMN default_campaign_id TEXT REFERENCES campaigns(id) ON DELETE SET NULL;

INSERT INTO schema_migrations (version, name) VALUES (73, '073_campaigns');

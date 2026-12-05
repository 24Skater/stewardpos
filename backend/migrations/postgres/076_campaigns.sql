-- T-70: campaigns (fundraisers) and the tag a sale carries. A sale has at most one campaign_id; a register may name a
-- default. Dates are the store's calendar days as YYYY-MM-DD text. Money is integer cents. There is no StewardTable
-- schema in this repo, so names are plain; external_source and external_id are kept for a later sync.
-- Foreign keys are not checked under row-level security, so the app refuses another org's campaign id before any write.
CREATE TABLE campaigns (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT current_setting('app.org_id')::uuid REFERENCES organizations(id),
  name VARCHAR(120) NOT NULL,
  starts_on VARCHAR(10),
  ends_on VARCHAR(10),
  goal_cents BIGINT CHECK (goal_cents IS NULL OR goal_cents > 0),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  external_source VARCHAR(50),
  external_id VARCHAR(100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT campaigns_dates CHECK (starts_on IS NULL OR ends_on IS NULL OR ends_on >= starts_on),
  CONSTRAINT campaigns_external UNIQUE (org_id, external_source, external_id)
);
CREATE UNIQUE INDEX campaigns_name ON campaigns (org_id, LOWER(name));

ALTER TABLE campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE campaigns FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON campaigns FOR ALL
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

ALTER TABLE orders ADD COLUMN IF NOT EXISTS campaign_id UUID REFERENCES campaigns(id);
CREATE INDEX IF NOT EXISTS idx_orders_campaign ON orders (org_id, campaign_id) WHERE campaign_id IS NOT NULL;
ALTER TABLE registers ADD COLUMN IF NOT EXISTS default_campaign_id UUID REFERENCES campaigns(id) ON DELETE SET NULL;

INSERT INTO schema_migrations (version, name) VALUES (76, '076_campaigns')
ON CONFLICT (version) DO NOTHING;

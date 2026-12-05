-- T-37: membership benefits at the register.
-- Free items used per subscription period, and the prepaid credit ledger. Credit is a signed ledger
-- (grant positive, spend negative); a balance is always the sum of its rows, never stored.
CREATE TABLE membership_benefit_usage (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT current_setting('app.org_id')::uuid REFERENCES organizations(id),
  subscription_id UUID NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  period_start DATE NOT NULL,
  product_id UUID NOT NULL,
  qty INTEGER NOT NULL CHECK (qty >= 0),
  CONSTRAINT membership_benefit_usage_key UNIQUE (org_id, subscription_id, period_start, product_id)
);

CREATE TABLE membership_credit_ledger (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT current_setting('app.org_id')::uuid REFERENCES organizations(id),
  subscription_id UUID NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  kind VARCHAR(10) NOT NULL CHECK (kind IN ('grant', 'spend')),
  amount_cents BIGINT NOT NULL CHECK (amount_cents <> 0),
  period_start DATE,
  order_id UUID REFERENCES orders(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_membership_credit_ledger_sub ON membership_credit_ledger (org_id, subscription_id);
-- One grant per subscription period, however many times the renewal runs.
CREATE UNIQUE INDEX membership_credit_grant_period ON membership_credit_ledger (org_id, subscription_id, period_start) WHERE kind = 'grant';

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['membership_benefit_usage', 'membership_credit_ledger']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I FOR ALL
         USING (org_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid)
         WITH CHECK (org_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid)', t);
  END LOOP;
END $$;

INSERT INTO schema_migrations (version, name) VALUES (60, '060_membership_benefits')
ON CONFLICT (version) DO NOTHING;

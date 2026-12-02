-- T-36: membership plans, subscriptions and renewals (manual payment). Money is integer cents.
-- Dates are the org's local calendar dates (settings.timezone), not instants, so a renewal falls on
-- the day the customer expects wherever the server runs.
-- An invoice outlives a subscription: renewals point at invoices with SET NULL, and a deleted customer
-- takes their subscriptions with them. A plan in use cannot be deleted (RESTRICT); deactivate it.
CREATE TABLE membership_plans (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT current_setting('app.org_id')::uuid REFERENCES organizations(id),
  name VARCHAR(255) NOT NULL,
  price_cents BIGINT NOT NULL CHECK (price_cents > 0),
  "interval" VARCHAR(8) NOT NULL CHECK ("interval" IN ('month', 'quarter', 'year')),
  benefits JSONB NOT NULL DEFAULT '{}',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE subscriptions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT current_setting('app.org_id')::uuid REFERENCES organizations(id),
  customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  plan_id UUID NOT NULL REFERENCES membership_plans(id) ON DELETE RESTRICT,
  status VARCHAR(10) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'cancelled', 'past_due')),
  current_period_start DATE NOT NULL,
  next_renewal_at DATE NOT NULL,
  payment_mode VARCHAR(8) NOT NULL DEFAULT 'manual' CHECK (payment_mode IN ('manual', 'card')),
  card_token_ref TEXT,
  -- `<period start>:<offset>` of the last dunning message claimed, so an hourly job sends each one once.
  last_reminder VARCHAR(20),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_subscriptions_org ON subscriptions (org_id);
CREATE INDEX idx_subscriptions_customer ON subscriptions (customer_id);
CREATE INDEX idx_subscriptions_status_renewal ON subscriptions (status, next_renewal_at);

-- The unique key is what makes the renewal job safe to run twice or from two processes.
CREATE TABLE subscription_renewals (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT current_setting('app.org_id')::uuid REFERENCES organizations(id),
  subscription_id UUID NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  period_start DATE NOT NULL,
  invoice_id UUID REFERENCES invoices(id) ON DELETE SET NULL,
  CONSTRAINT subscription_renewals_period UNIQUE (org_id, subscription_id, period_start)
);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['membership_plans', 'subscriptions', 'subscription_renewals']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I FOR ALL
         USING (org_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid)
         WITH CHECK (org_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid)', t);
  END LOOP;
END $$;
CREATE INDEX idx_membership_plans_org ON membership_plans (org_id);

INSERT INTO schema_migrations (version, name) VALUES (59, '059_memberships')
ON CONFLICT (version) DO NOTHING;

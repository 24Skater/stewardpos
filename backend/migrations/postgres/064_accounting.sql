-- T-39: accounting. account_mappings says which ledger account each journal source posts to;
-- accounting_sync_log records what was pushed to an accounting provider (T-40) per business day.
-- source_id NULL is the default mapping for a kind; the partial index keeps that one row unique too,
-- because UNIQUE treats NULLs as distinct.
CREATE TABLE account_mappings (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT current_setting('app.org_id')::uuid REFERENCES organizations(id),
  source_kind VARCHAR(30) NOT NULL,
  source_id TEXT,
  account_ref TEXT NOT NULL CHECK (length(account_ref) > 0),
  CONSTRAINT account_mappings_source UNIQUE (org_id, source_kind, source_id)
);
CREATE UNIQUE INDEX account_mappings_default ON account_mappings (org_id, source_kind) WHERE source_id IS NULL;

CREATE TABLE accounting_sync_log (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT current_setting('app.org_id')::uuid REFERENCES organizations(id),
  provider VARCHAR(30) NOT NULL,
  business_date DATE NOT NULL,
  status VARCHAR(10) NOT NULL CHECK (status IN ('pending', 'posted', 'failed')),
  external_ref TEXT,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT accounting_sync_day UNIQUE (org_id, provider, business_date)
);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['account_mappings', 'accounting_sync_log']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I FOR ALL
         USING (org_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid)
         WITH CHECK (org_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid)', t);
  END LOOP;
END $$;

INSERT INTO schema_migrations (version, name) VALUES (64, '064_accounting')

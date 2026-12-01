-- T-50: Postgres enforces tenant isolation. Every table with org_id gets ENABLE + FORCE row-level
-- security and one policy, tenant_isolation, matching rows to the request's org (`app.org_id`, set per
-- transaction by the pool wrapper). FORCE makes the policy bind the table owner too. The migrator's owner
-- is a superuser or has BYPASSRLS (it must, to create the BYPASSRLS system role), so FORCE never binds it;
-- it binds any other role that comes to own a table. The app role owns nothing and is checked at startup.
--
-- NULLIF: once a pooled connection has run a transaction-local set_config, current_setting returns ''
-- rather than NULL, and ''::uuid would error. Unset and empty both mean "no org", which matches nothing.

DO $$
DECLARE t TEXT;
BEGIN
  FOR t IN
    SELECT c.table_name FROM information_schema.columns c
      JOIN information_schema.tables b ON b.table_schema = c.table_schema AND b.table_name = c.table_name
     WHERE c.table_schema = 'public' AND c.column_name = 'org_id' AND b.table_type = 'BASE TABLE'
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I FOR ALL
         USING (org_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid)
         WITH CHECK (org_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid)', t);
    -- Every policy check filters on org_id; a table with no org_id-leading index scans in full.
    IF NOT EXISTS (
      SELECT 1 FROM pg_index i
        JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
       WHERE i.indrelid = format('public.%I', t)::regclass AND a.attname = 'org_id'
    ) THEN
      EXECUTE format('CREATE INDEX %I ON %I (org_id)', 'idx_' || t || '_org', t);
    END IF;
  END LOOP;
END $$;

-- organizations has no org_id; its key is the org. The app role sees only its own row: the others hold
-- every other tenant's name, slug and register policy, and no app path reads another org's row.
-- Listing orgs (jobs) goes through the system role. Foreign keys to organizations bypass RLS, as all FK
-- checks do, so tenant inserts are unaffected.
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE organizations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON organizations;
CREATE POLICY tenant_isolation ON organizations FOR ALL
  USING (id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (id = NULLIF(current_setting('app.org_id', true), '')::uuid);

INSERT INTO schema_migrations (version, name) VALUES (57, '057_row_level_security')
ON CONFLICT (version) DO NOTHING;

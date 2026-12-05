-- T-40: one connection per org and accounting provider. `credentials` is a JSON bag of the shop's own
-- Intuit client id and secret and the OAuth tokens, each string encrypted with credentialCrypto.
-- connect_nonce is the single-use half of the OAuth state: the callback clears it atomically.
CREATE TABLE accounting_connections (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT current_setting('app.org_id')::uuid REFERENCES organizations(id),
  provider VARCHAR(30) NOT NULL,
  credentials TEXT,
  realm_id TEXT,
  environment VARCHAR(10) NOT NULL DEFAULT 'production' CHECK (environment IN ('sandbox', 'production')),
  connect_nonce TEXT,
  connect_expires_at BIGINT,
  connected_at BIGINT,
  CONSTRAINT accounting_connections_provider UNIQUE (org_id, provider)
);

ALTER TABLE accounting_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounting_connections FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON accounting_connections FOR ALL
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

INSERT INTO schema_migrations (version, name) VALUES (67, '067_accounting_connections')

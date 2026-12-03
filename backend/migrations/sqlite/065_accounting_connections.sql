-- Counterpart to the Postgres migration of the same purpose (067).
CREATE TABLE accounting_connections (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  provider TEXT NOT NULL,
  credentials TEXT,
  realm_id TEXT,
  environment TEXT NOT NULL DEFAULT 'production' CHECK (environment IN ('sandbox', 'production')),
  connect_nonce TEXT,
  connect_expires_at INTEGER,
  connected_at INTEGER,
  UNIQUE (org_id, provider)
);

INSERT INTO schema_migrations (version, name) VALUES (65, '065_accounting_connections');

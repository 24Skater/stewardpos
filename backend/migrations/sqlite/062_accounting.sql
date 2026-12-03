-- Counterpart to the Postgres migration of the same purpose (063).
CREATE TABLE account_mappings (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  source_kind TEXT NOT NULL,
  source_id TEXT,
  account_ref TEXT NOT NULL CHECK (length(account_ref) > 0),
  UNIQUE (org_id, source_kind, source_id)
);
CREATE UNIQUE INDEX account_mappings_default ON account_mappings (org_id, source_kind) WHERE source_id IS NULL;

CREATE TABLE accounting_sync_log (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  provider TEXT NOT NULL,
  business_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'posted', 'failed')),
  external_ref TEXT,
  error TEXT,
  created_at INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  UNIQUE (org_id, provider, business_date)
);

INSERT INTO schema_migrations (version, name) VALUES (62, '062_accounting');

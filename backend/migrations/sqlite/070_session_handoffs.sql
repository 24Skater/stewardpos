-- Counterpart to the Postgres migration of the same purpose (073). Hand-offs exist only between hosted
-- orgs, so this table stays empty on SQLite; it exists to keep the two schemas alike.
CREATE TABLE session_handoffs (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  identity_id TEXT NOT NULL,
  session_version INTEGER NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE INDEX idx_session_handoffs_org ON session_handoffs (org_id, user_id);

INSERT INTO schema_migrations (version, name) VALUES (70, '070_session_handoffs');

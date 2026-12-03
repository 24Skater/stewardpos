-- Counterpart to the Postgres migration of the same purpose (067). Invites are issued only by hosted
-- provisioning, so this table stays empty on SQLite; it exists to keep the two schemas alike.
CREATE TABLE user_invites (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE INDEX idx_user_invites_org ON user_invites (org_id, user_id);

INSERT INTO schema_migrations (version, name) VALUES (65, '065_user_invites');

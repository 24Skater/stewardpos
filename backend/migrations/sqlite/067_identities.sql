-- Counterpart to the Postgres migration of the same purpose (069): one sign-in identity per person.
-- SQLite holds one org, so every identity has exactly one users row. A case-only email collision fails
-- on identities_email here; the Postgres migration names the rows. One transaction, so a failure
-- leaves nothing behind and the migration can simply be run again.
BEGIN;
CREATE TABLE identities (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  email TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  password_failed_count INTEGER NOT NULL DEFAULT 0,
  password_locked_until INTEGER,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  session_version INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000)
);
CREATE UNIQUE INDEX identities_email ON identities (lower(email));

ALTER TABLE users ADD COLUMN identity_id TEXT REFERENCES identities(id);
CREATE UNIQUE INDEX users_org_identity ON users (org_id, identity_id);
CREATE INDEX idx_users_identity ON users (identity_id);

INSERT INTO identities (email, password_hash, password_failed_count, password_locked_until, must_change_password)
SELECT email, password_hash, password_failed_count, password_locked_until, must_change_password
  FROM users WHERE identity_id IS NULL;
UPDATE users SET identity_id = (SELECT i.id FROM identities i WHERE i.email = users.email)
 WHERE identity_id IS NULL;

INSERT INTO schema_migrations (version, name) VALUES (67, '067_identities');
COMMIT;

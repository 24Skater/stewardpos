-- Counterpart to the Postgres migration of the same number. Instants are epoch milliseconds (UTC).
CREATE TABLE IF NOT EXISTS customer_displays (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  register_id TEXT NOT NULL REFERENCES registers(id) ON DELETE CASCADE,
  is_touch INTEGER NOT NULL DEFAULT 0,
  pairing_code_prefix TEXT NOT NULL,
  pairing_code_hash TEXT NOT NULL,
  pairing_expires_at INTEGER NOT NULL,
  token_prefix TEXT,
  token_hash TEXT,
  enrolled_at INTEGER,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER,
  revoked_by TEXT REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_customer_displays_register ON customer_displays (org_id, register_id);
CREATE INDEX IF NOT EXISTS idx_customer_displays_pairing_prefix ON customer_displays (pairing_code_prefix);
CREATE INDEX IF NOT EXISTS idx_customer_displays_token_prefix ON customer_displays (token_prefix);

INSERT INTO schema_migrations (version, name) VALUES (53, '053_customer_displays');

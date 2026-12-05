-- Counterpart to the Postgres migration of the same number. JSON is stored as TEXT.
CREATE TABLE IF NOT EXISTS display_states (
  register_id TEXT PRIMARY KEY REFERENCES registers(id) ON DELETE CASCADE,
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  version INTEGER NOT NULL DEFAULT 1,
  snapshot TEXT NOT NULL,
  base_cents INTEGER NOT NULL DEFAULT 0,
  choice TEXT,
  updated_at INTEGER NOT NULL
);

INSERT INTO schema_migrations (version, name) VALUES (54, '054_display_states');

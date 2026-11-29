-- Counterpart to the Postgres migration of the same number. Instants are epoch milliseconds (UTC).
CREATE TABLE IF NOT EXISTS time_entries (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  clock_in_at INTEGER NOT NULL,
  clock_out_at INTEGER,
  register_shift_id TEXT REFERENCES register_shifts(id) ON DELETE SET NULL,
  event_label TEXT,
  is_volunteer INTEGER NOT NULL DEFAULT 0,
  auto_closed INTEGER NOT NULL DEFAULT 0,
  CHECK (clock_out_at IS NULL OR clock_out_at >= clock_in_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_time_entries_one_open ON time_entries (user_id) WHERE clock_out_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_time_entries_org_in ON time_entries (org_id, clock_in_at);
CREATE INDEX IF NOT EXISTS idx_time_entries_user_in ON time_entries (user_id, clock_in_at);

CREATE TABLE IF NOT EXISTS time_breaks (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  entry_id TEXT NOT NULL REFERENCES time_entries(id) ON DELETE CASCADE,
  start_at INTEGER NOT NULL,
  end_at INTEGER,
  CHECK (end_at IS NULL OR end_at >= start_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_time_breaks_one_open ON time_breaks (entry_id) WHERE end_at IS NULL;

CREATE TABLE IF NOT EXISTS time_entry_edits (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  entry_id TEXT NOT NULL REFERENCES time_entries(id) ON DELETE CASCADE,
  editor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  supervisor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  reason TEXT NOT NULL,
  before TEXT NOT NULL,
  after TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_time_entry_edits_entry ON time_entry_edits (entry_id);

UPDATE roles
SET permissions = json_set(permissions, '$.timeclock', json('{"read":true,"write":true,"delete":true}'))
WHERE system_role = 'admin' AND json_extract(permissions, '$.timeclock') IS NULL;
UPDATE roles
SET permissions = json_set(permissions, '$.timeclock', json('{"read":true,"write":true,"delete":false}'))
WHERE system_role = 'supervisor' AND json_extract(permissions, '$.timeclock') IS NULL;

INSERT INTO schema_migrations (version, name) VALUES (51, '051_time_clock');

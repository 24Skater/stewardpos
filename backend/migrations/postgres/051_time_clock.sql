-- T-28: time clock. Staff clock in and out by PIN at a register.
--
-- All instants are TIMESTAMPTZ (UTC). "Which day or week" is decided at read time in the store's
-- timezone, never stored.
--
-- Hours are payroll records: a user with hours cannot be deleted (deactivate them instead), like a
-- user with sales. The admin data reset deletes time entries before users. The editor and supervisor on an edit are SET NULL so a
-- departed manager never blocks anything. The till shift link is SET NULL for the same reason.
CREATE TABLE IF NOT EXISTS time_entries (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  user_id UUID NOT NULL REFERENCES users(id),
  clock_in_at TIMESTAMPTZ NOT NULL,
  clock_out_at TIMESTAMPTZ,
  register_shift_id UUID REFERENCES register_shifts(id) ON DELETE SET NULL,
  event_label VARCHAR(100),
  is_volunteer BOOLEAN NOT NULL DEFAULT FALSE,
  -- Set when the system, not the person, closed a forgotten punch; a supervisor should review it.
  auto_closed BOOLEAN NOT NULL DEFAULT FALSE,
  CONSTRAINT time_entries_order CHECK (clock_out_at IS NULL OR clock_out_at >= clock_in_at)
);
-- At most one open entry per user: the database refuses a double clock-in even if two requests race.
CREATE UNIQUE INDEX IF NOT EXISTS idx_time_entries_one_open ON time_entries (user_id) WHERE clock_out_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_time_entries_org_in ON time_entries (org_id, clock_in_at);
CREATE INDEX IF NOT EXISTS idx_time_entries_user_in ON time_entries (user_id, clock_in_at);

CREATE TABLE IF NOT EXISTS time_breaks (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  entry_id UUID NOT NULL REFERENCES time_entries(id) ON DELETE CASCADE,
  start_at TIMESTAMPTZ NOT NULL,
  end_at TIMESTAMPTZ,
  CONSTRAINT time_breaks_order CHECK (end_at IS NULL OR end_at >= start_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_time_breaks_one_open ON time_breaks (entry_id) WHERE end_at IS NULL;

-- Every supervised edit of a punch: who changed it, who approved, why, and the before and after.
CREATE TABLE IF NOT EXISTS time_entry_edits (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  entry_id UUID NOT NULL REFERENCES time_entries(id) ON DELETE CASCADE,
  editor_id UUID REFERENCES users(id) ON DELETE SET NULL,
  supervisor_id UUID REFERENCES users(id) ON DELETE SET NULL,
  reason TEXT NOT NULL,
  before JSONB NOT NULL,
  after JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_time_entry_edits_entry ON time_entry_edits (entry_id);

-- New permission resource for existing roles. Roles made by the seeder after this carry it already.
-- Admin and Supervisor see everyone's hours and may edit them (Admin may also delete); other roles
-- get nothing (anyone can still see their own hours).
UPDATE roles
SET permissions = permissions || jsonb_build_object('timeclock', jsonb_build_object('read', true, 'write', true, 'delete', true))
WHERE system_role = 'admin' AND NOT (permissions ? 'timeclock');
UPDATE roles
SET permissions = permissions || jsonb_build_object('timeclock', jsonb_build_object('read', true, 'write', true, 'delete', false))
WHERE system_role = 'supervisor' AND NOT (permissions ? 'timeclock');

INSERT INTO schema_migrations (version, name) VALUES (51, '051_time_clock')
ON CONFLICT (version) DO NOTHING;

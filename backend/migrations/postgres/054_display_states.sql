-- T-32 follow-up: the sale a register's customer display is showing, kept in the database instead of
-- API process memory so a restart loses nothing and a stream that reconnects gets the current sale.
-- One row per register. `snapshot` is the read-only view the server built (no cost, margin, ids, staff
-- or customer data); `choice` is the display's tip pick until the register applies it. `version` rises
-- on every write and `updated_at` (epoch ms) lets a late, older write be refused.
CREATE TABLE IF NOT EXISTS display_states (
  register_id UUID PRIMARY KEY REFERENCES registers(id) ON DELETE CASCADE,
  org_id UUID NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  version INTEGER NOT NULL DEFAULT 1,
  snapshot JSONB NOT NULL,
  base_cents INTEGER NOT NULL DEFAULT 0,
  choice JSONB,
  updated_at BIGINT NOT NULL
);

INSERT INTO schema_migrations (version, name) VALUES (54, '054_display_states')
ON CONFLICT (version) DO NOTHING;

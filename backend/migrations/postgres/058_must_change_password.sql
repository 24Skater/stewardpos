-- A provisioned administrator signs in with a temporary password and must replace it first (T-52).
ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false;

INSERT INTO schema_migrations (version, name) VALUES (58, '058_must_change_password')
ON CONFLICT (version) DO NOTHING;

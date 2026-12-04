-- T-62a: one sign-in identity per person, shared by that person's per-org users rows
-- (docs/plans/T-62-MULTI-ORG-DESIGN.md). Schema and backfill only: login still reads users until T-62b.
--
-- identities has no org_id. It is reachable only through services/systemDb.ts: the migrator revokes every
-- app-role privilege on it after each run (dbRoles.SYSTEM_ONLY_TABLES), and the startup check refuses
-- to run if the app role holds one.
--
-- users.email keeps its global unique here, so the ON CONFLICT (email) inserts and owner_email_taken
-- keep working; T-62c swaps it for a per-org unique when adding people moves to invites.

-- Emails that differ only by case would collide on identities_email. Stop and name them.
DO $$
DECLARE dup TEXT;
BEGIN
  SELECT string_agg(email, ', ' ORDER BY email) INTO dup FROM users
   WHERE lower(email) IN (SELECT lower(email) FROM users GROUP BY lower(email) HAVING count(*) > 1);
  IF dup IS NOT NULL THEN
    RAISE EXCEPTION 'Users with emails that differ only by case: %. Rename one of each, then migrate again.', dup;
  END IF;
END $$;

CREATE TABLE identities (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  email VARCHAR(255) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  password_failed_count INTEGER NOT NULL DEFAULT 0,
  password_locked_until TIMESTAMP,
  must_change_password BOOLEAN NOT NULL DEFAULT false,
  -- Owner decision 5: bumped by a password change, reset or lockout; sessions minted under an older
  -- version are refused on every org host (T-62b).
  session_version INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX identities_email ON identities (lower(email));

ALTER TABLE users ADD COLUMN identity_id UUID REFERENCES identities(id);
ALTER TABLE users ADD CONSTRAINT users_org_identity UNIQUE (org_id, identity_id);
CREATE INDEX idx_users_identity ON users (identity_id);

-- One identity per existing user: users.email is globally unique today, so nothing merges. The owner
-- role runs this and bypasses RLS, so it sees every org.
WITH created AS (
  INSERT INTO identities (email, password_hash, password_failed_count, password_locked_until, must_change_password)
  SELECT email, password_hash, password_failed_count, password_locked_until, must_change_password
    FROM users WHERE identity_id IS NULL
  RETURNING id, email
)
UPDATE users u SET identity_id = c.id FROM created c WHERE u.email = c.email;

INSERT INTO schema_migrations (version, name) VALUES (69, '069_identities')
ON CONFLICT (version) DO NOTHING;

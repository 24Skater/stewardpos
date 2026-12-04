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

-- Default privileges have just granted the app and system roles DML here. Take every grant back at
-- once, in this transaction, so the app role never holds one, not even until the migrator's REVOKE;
-- provisionRoles re-grants the system role.
DO $$
DECLARE g TEXT;
BEGIN
  FOR g IN SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(r.rolname) END
             FROM pg_class c, aclexplode(c.relacl) a LEFT JOIN pg_roles r ON r.oid = a.grantee
            WHERE c.oid = 'identities'::regclass AND a.grantee <> c.relowner
  LOOP
    EXECUTE format('REVOKE ALL ON identities FROM %s', g);
  END LOOP;
END $$;

ALTER TABLE users ADD COLUMN identity_id UUID REFERENCES identities(id);
ALTER TABLE users ADD CONSTRAINT users_org_identity UNIQUE (org_id, identity_id);
CREATE INDEX idx_users_identity ON users (identity_id);

-- Linking a users row to an identity is the system path's job (T-62b, T-62c). The app role could
-- otherwise point a row at any identity, since foreign keys check with the owner's rights.
CREATE FUNCTION users_identity_link_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.identity_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.identity_id IS DISTINCT FROM OLD.identity_id)
     AND NOT (SELECT rolbypassrls OR rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION 'users.identity_id is set only through the system path' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER users_identity_link_guard BEFORE INSERT OR UPDATE OF identity_id ON users
  FOR EACH ROW EXECUTE FUNCTION users_identity_link_guard();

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

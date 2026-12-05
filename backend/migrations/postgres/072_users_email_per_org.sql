-- T-62c: a person may hold a users row in several orgs, so users.email is unique per org, not globally
-- (docs/plans/T-62-MULTI-ORG-DESIGN.md). Sign-in is by the identity, which stays unique by email
-- (identities_email); a users row is linked to it only when its holder proves the identity.
--
-- Inserts that used ON CONFLICT (email) name the new index instead: ON CONFLICT (org_id, lower(email)).

-- Within one org, addresses that differ only by case would collide on the new index. Stop and name them.
DO $$
DECLARE dup TEXT;
BEGIN
  SELECT string_agg(email, ', ' ORDER BY email) INTO dup FROM users u
   WHERE EXISTS (SELECT 1 FROM users x WHERE x.org_id = u.org_id AND x.id <> u.id AND lower(x.email) = lower(u.email));
  IF dup IS NOT NULL THEN
    RAISE EXCEPTION 'Users in one org with emails that differ only by case: %. Rename one of each, then migrate again.', dup;
  END IF;
END $$;

ALTER TABLE users DROP CONSTRAINT users_email_key;
CREATE UNIQUE INDEX users_org_email ON users (org_id, lower(email));

INSERT INTO schema_migrations (version, name) VALUES (72, '072_users_email_per_org')
ON CONFLICT (version) DO NOTHING;

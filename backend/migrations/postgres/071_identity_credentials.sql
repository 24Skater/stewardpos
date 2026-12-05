-- T-62b: sign-in moves to identities (docs/plans/T-62-MULTI-ORG-DESIGN.md). Two catch-up steps for the
-- window since 069, when passwords, lockouts and new users rows were still written only to users:
--   1. link every users row created since 069, and
--   2. copy each linked row's credentials into its identity, so a password changed since 069 does not
--      revert to the one 069 copied.
-- The owner role runs this and bypasses RLS and the identity_id guard trigger, so it sees every org.

-- Emails that differ only by case would collide on identities_email. Stop and name them, as 069 did.
DO $$
DECLARE dup TEXT;
BEGIN
  SELECT string_agg(email, ', ' ORDER BY email) INTO dup FROM users
   WHERE lower(email) IN (SELECT lower(email) FROM users GROUP BY lower(email) HAVING count(*) > 1);
  IF dup IS NOT NULL THEN
    RAISE EXCEPTION 'Users with emails that differ only by case: %. Rename one of each, then migrate again.', dup;
  END IF;
END $$;

-- An unlinked row whose address belongs to an identity nobody links to (its owner was deleted since 069)
-- takes that identity over: nobody can sign in to it, so nothing is lost.
UPDATE users u SET identity_id = i.id FROM identities i
 WHERE u.identity_id IS NULL AND lower(i.email) = lower(u.email)
   AND NOT EXISTS (SELECT 1 FROM users x WHERE x.identity_id = i.id);

DO $$
DECLARE dup TEXT;
BEGIN
  SELECT string_agg(u.email, ', ' ORDER BY u.email) INTO dup FROM users u
   WHERE u.identity_id IS NULL AND EXISTS (SELECT 1 FROM identities i WHERE lower(i.email) = lower(u.email));
  IF dup IS NOT NULL THEN
    RAISE EXCEPTION 'Users whose email differs only by case from another person''s sign-in: %. Rename one of each, then migrate again.', dup;
  END IF;
END $$;

WITH created AS (
  INSERT INTO identities (email, password_hash, password_failed_count, password_locked_until, must_change_password)
  SELECT email, password_hash, password_failed_count, password_locked_until, must_change_password
    FROM users WHERE identity_id IS NULL
  RETURNING id, email
)
UPDATE users u SET identity_id = c.id FROM created c WHERE u.identity_id IS NULL AND u.email = c.email;

UPDATE identities i
   SET email = u.email, password_hash = u.password_hash, password_failed_count = u.password_failed_count,
       password_locked_until = u.password_locked_until, must_change_password = u.must_change_password
  FROM users u WHERE u.identity_id = i.id;

INSERT INTO schema_migrations (version, name) VALUES (71, '071_identity_credentials')
ON CONFLICT (version) DO NOTHING;

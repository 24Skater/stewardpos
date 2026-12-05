-- Counterpart to the Postgres migration of the same purpose (071): link users rows created since 067,
-- then copy each linked row's credentials into its identity so a password changed since 067 survives.
-- One transaction, as 067: a failure leaves nothing behind and the migration can be run again.
BEGIN;
-- A row whose address belongs to an identity nobody links to (its owner was deleted) takes it over.
UPDATE users SET identity_id = (SELECT i.id FROM identities i WHERE lower(i.email) = lower(users.email))
 WHERE identity_id IS NULL
   AND EXISTS (SELECT 1 FROM identities i WHERE lower(i.email) = lower(users.email)
                 AND NOT EXISTS (SELECT 1 FROM users x WHERE x.identity_id = i.id));

-- A remaining row that collides with someone's sign-in fails on identities_email here (the Postgres
-- migration names the rows); SQLite holds one org, so this is the operator's own database.
INSERT INTO identities (email, password_hash, password_failed_count, password_locked_until, must_change_password)
SELECT email, password_hash, password_failed_count, password_locked_until, must_change_password
  FROM users WHERE identity_id IS NULL;
UPDATE users SET identity_id = (SELECT i.id FROM identities i WHERE i.email = users.email)
 WHERE identity_id IS NULL;

UPDATE identities SET
  email = (SELECT u.email FROM users u WHERE u.identity_id = identities.id),
  password_hash = (SELECT u.password_hash FROM users u WHERE u.identity_id = identities.id),
  password_failed_count = (SELECT u.password_failed_count FROM users u WHERE u.identity_id = identities.id),
  password_locked_until = (SELECT u.password_locked_until FROM users u WHERE u.identity_id = identities.id),
  must_change_password = (SELECT u.must_change_password FROM users u WHERE u.identity_id = identities.id)
 WHERE EXISTS (SELECT 1 FROM users u WHERE u.identity_id = identities.id);

INSERT INTO schema_migrations (version, name) VALUES (69, '069_identity_credentials');
COMMIT;

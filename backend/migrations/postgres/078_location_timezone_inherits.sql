-- T-78: a location's time zone is optional; NULL means "use the store's zone" (settings.timezone).
-- The column was NOT NULL DEFAULT 'UTC', so nearly every location says 'UTC' only because nobody set it. Keeping
-- those rows would pin their days to UTC and bring the wrong-day bug back once the store sets its real zone, so
-- every 'UTC' becomes NULL (an explicitly chosen non-UTC zone is kept; a location really on UTC can set it again).
-- The migrator connects as the owner, which bypasses row-level security, so the UPDATE spans every org.
-- Running it again changes nothing the first run did not: the DDL is idempotent and 'UTC' rows are already NULL.
ALTER TABLE locations ALTER COLUMN timezone DROP DEFAULT;
ALTER TABLE locations ALTER COLUMN timezone DROP NOT NULL;
UPDATE locations SET timezone = NULL WHERE timezone = 'UTC';

INSERT INTO schema_migrations (version, name) VALUES (78, '078_location_timezone_inherits')
ON CONFLICT (version) DO NOTHING;

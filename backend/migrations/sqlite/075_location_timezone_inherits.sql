-- Counterpart to Postgres 078 (T-78): locations.timezone becomes nullable with no default; NULL means "use the
-- store's zone", and every 'UTC' (the old default) becomes NULL.
-- SQLite cannot drop NOT NULL in place, and rebuilding `locations` would mean dropping a table that registers
-- reference by foreign key. Instead the column is replaced: add a nullable copy, fill it, drop the old column
-- (it has no index, key or check), and give the copy the old name. Keys, indexes and triggers are untouched.
ALTER TABLE locations ADD COLUMN timezone_new TEXT;
UPDATE locations SET timezone_new = CASE WHEN timezone = 'UTC' THEN NULL ELSE timezone END;
ALTER TABLE locations DROP COLUMN timezone;
ALTER TABLE locations RENAME COLUMN timezone_new TO timezone;

INSERT INTO schema_migrations (version, name) VALUES (75, '075_location_timezone_inherits');

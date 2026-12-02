-- Single-org SQLite never provisions an administrator; the column keeps both adapters' user shape the same.
ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0;

INSERT INTO schema_migrations (version, name) VALUES (56, '056_must_change_password');

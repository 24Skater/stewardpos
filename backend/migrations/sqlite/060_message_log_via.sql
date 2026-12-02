-- Counterpart to the Postgres migration of the same purpose (062): marks platform add-on sends for the daily cap.
ALTER TABLE message_log ADD COLUMN via TEXT CHECK (via IS NULL OR via = 'platform');

CREATE INDEX IF NOT EXISTS idx_message_log_via ON message_log(channel, via, created_at DESC);

INSERT INTO schema_migrations (version, name) VALUES (60, '060_message_log_via');

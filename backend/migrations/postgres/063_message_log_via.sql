-- T-55: marks messages sent through the platform add-on so the per-org daily cap can count them.
-- message_log already carries org_id and its tenant_isolation policy; a column adds no new policy.
ALTER TABLE message_log ADD COLUMN IF NOT EXISTS via VARCHAR(10) CHECK (via IS NULL OR via = 'platform');

CREATE INDEX IF NOT EXISTS idx_message_log_org_via ON message_log(org_id, channel, via, created_at DESC);

INSERT INTO schema_migrations (version, name) VALUES (63, '063_message_log_via')
ON CONFLICT (version) DO NOTHING;

-- T-59: each outbound webhook subscription chooses whether customer email and phone are sent.
-- Existing subscriptions keep receiving them, so nothing breaks on upgrade.
ALTER TABLE webhook_subscriptions
  ADD COLUMN IF NOT EXISTS include_customer_contact BOOLEAN NOT NULL DEFAULT TRUE;

INSERT INTO schema_migrations (version, name) VALUES (65, '065_webhook_data_scope')
ON CONFLICT (version) DO NOTHING;

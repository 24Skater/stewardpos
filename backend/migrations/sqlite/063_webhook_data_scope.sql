-- T-59: each outbound webhook subscription chooses whether customer email and phone are sent.
-- Existing subscriptions keep receiving them, so nothing breaks on upgrade.
ALTER TABLE webhook_subscriptions ADD COLUMN include_customer_contact INTEGER NOT NULL DEFAULT 1;

INSERT INTO schema_migrations (version, name) VALUES (63, '063_webhook_data_scope');

-- Counterpart to the Postgres migration of the same purpose (061): processor references only.
ALTER TABLE subscriptions ADD COLUMN stripe_customer_ref TEXT;

INSERT INTO schema_migrations (version, name) VALUES (59, '059_recurring_card');

-- T-38: card-on-file renewals. Only processor references are stored (Stripe `cus_...` here and
-- `pm_...` in card_token_ref), never a card number, expiry or cvc. subscriptions already carries
-- org_id and its tenant_isolation policy (059).
ALTER TABLE subscriptions ADD COLUMN stripe_customer_ref TEXT;

INSERT INTO schema_migrations (version, name) VALUES (61, '061_recurring_card')
ON CONFLICT (version) DO NOTHING;

-- T-49: the schema half of per-org tenancy. No policies yet (T-50 is the switch).
--
--   1. org_id on the eighteen tenant tables that lacked it, backfilled from the parent row
--   2. org_id NOT NULL everywhere (payment_attempts included), and its DEFAULT read from the
--      request's org (`app.org_id`, set per statement by the pool wrapper). No missing_ok: an insert
--      with no org context errors rather than landing in a guessed org.
--   3. per-org uniques, a per-org settings row, and webhook_events keyed by (org_id, id)
--
-- A row with no parent to inherit from (loyalty_programs, webhook_events, orphaned archives) goes to
-- the default org, which is the only org that can exist before this migration.

-- 1. New columns, nullable until backfilled.
ALTER TABLE api_keys              ADD COLUMN org_id UUID REFERENCES organizations(id);
ALTER TABLE archived_customers    ADD COLUMN org_id UUID REFERENCES organizations(id);
ALTER TABLE archived_orders       ADD COLUMN org_id UUID REFERENCES organizations(id);
ALTER TABLE archived_quotes       ADD COLUMN org_id UUID REFERENCES organizations(id);
ALTER TABLE customer_loyalty      ADD COLUMN org_id UUID REFERENCES organizations(id);
ALTER TABLE discount_usage        ADD COLUMN org_id UUID REFERENCES organizations(id);
ALTER TABLE employee_discounts    ADD COLUMN org_id UUID REFERENCES organizations(id);
ALTER TABLE loyalty_programs      ADD COLUMN org_id UUID REFERENCES organizations(id);
ALTER TABLE loyalty_transactions  ADD COLUMN org_id UUID REFERENCES organizations(id);
ALTER TABLE receipt_emails        ADD COLUMN org_id UUID REFERENCES organizations(id);
ALTER TABLE refund_transactions   ADD COLUMN org_id UUID REFERENCES organizations(id);
ALTER TABLE register_credentials  ADD COLUMN org_id UUID REFERENCES organizations(id);
ALTER TABLE register_overrides    ADD COLUMN org_id UUID REFERENCES organizations(id);
ALTER TABLE register_shifts       ADD COLUMN org_id UUID REFERENCES organizations(id);
ALTER TABLE tax_class_rates       ADD COLUMN org_id UUID REFERENCES organizations(id);
ALTER TABLE terminal_transactions ADD COLUMN org_id UUID REFERENCES organizations(id);
ALTER TABLE user_roles            ADD COLUMN org_id UUID REFERENCES organizations(id);
ALTER TABLE webhook_events        ADD COLUMN org_id UUID REFERENCES organizations(id);

-- 2. Backfill from the parent row, falling back to the default org.
UPDATE api_keys t SET org_id = COALESCE(
  (SELECT u.org_id FROM users u WHERE u.id = t.created_by), '00000000-0000-0000-0000-000000000001');
UPDATE archived_customers t SET org_id = COALESCE(
  (SELECT u.org_id FROM users u WHERE u.id = t.archived_by), '00000000-0000-0000-0000-000000000001');
UPDATE archived_orders t SET org_id = COALESCE(
  (SELECT u.org_id FROM users u WHERE u.id = t.created_by),
  (SELECT c.org_id FROM customers c WHERE c.id = t.customer_id), '00000000-0000-0000-0000-000000000001');
UPDATE archived_quotes t SET org_id = COALESCE(
  (SELECT u.org_id FROM users u WHERE u.id = t.created_by),
  (SELECT c.org_id FROM customers c WHERE c.id = t.customer_id), '00000000-0000-0000-0000-000000000001');
UPDATE customer_loyalty t SET org_id = COALESCE(
  (SELECT c.org_id FROM customers c WHERE c.id = t.customer_id), '00000000-0000-0000-0000-000000000001');
UPDATE discount_usage t SET org_id = COALESCE(
  (SELECT o.org_id FROM orders o WHERE o.id = t.order_id),
  (SELECT q.org_id FROM quotes q WHERE q.id = t.quote_id),
  (SELECT u.org_id FROM users u WHERE u.id = t.applied_by), '00000000-0000-0000-0000-000000000001');
UPDATE employee_discounts t SET org_id = COALESCE(
  (SELECT u.org_id FROM users u WHERE u.id = t.user_id), '00000000-0000-0000-0000-000000000001');
UPDATE loyalty_programs SET org_id = '00000000-0000-0000-0000-000000000001';
-- After customer_loyalty, its parent.
UPDATE loyalty_transactions t SET org_id = COALESCE(
  (SELECT cl.org_id FROM customer_loyalty cl WHERE cl.id = t.customer_loyalty_id),
  (SELECT o.org_id FROM orders o WHERE o.id = t.order_id), '00000000-0000-0000-0000-000000000001');
UPDATE receipt_emails t SET org_id = COALESCE(
  (SELECT o.org_id FROM orders o WHERE o.id = t.order_id),
  (SELECT r.org_id FROM returns r WHERE r.id = t.return_id), '00000000-0000-0000-0000-000000000001');
UPDATE refund_transactions t SET org_id = COALESCE(
  (SELECT r.org_id FROM returns r WHERE r.id = t.return_id),
  (SELECT o.org_id FROM orders o WHERE o.id = t.order_id), '00000000-0000-0000-0000-000000000001');
UPDATE register_credentials t SET org_id = COALESCE(
  (SELECT r.org_id FROM registers r WHERE r.id = t.register_id), '00000000-0000-0000-0000-000000000001');
UPDATE register_overrides t SET org_id = COALESCE(
  (SELECT r.org_id FROM registers r WHERE r.id = t.register_id), '00000000-0000-0000-0000-000000000001');
UPDATE register_shifts t SET org_id = COALESCE(
  (SELECT r.org_id FROM registers r WHERE r.id = t.register_id), '00000000-0000-0000-0000-000000000001');
UPDATE tax_class_rates t SET org_id = COALESCE(
  (SELECT c.org_id FROM tax_classes c WHERE c.id = t.class_id), '00000000-0000-0000-0000-000000000001');
UPDATE terminal_transactions t SET org_id = COALESCE(
  (SELECT o.org_id FROM orders o WHERE o.id = t.order_id), '00000000-0000-0000-0000-000000000001');
UPDATE user_roles t SET org_id = COALESCE(
  (SELECT u.org_id FROM users u WHERE u.id = t.user_id), '00000000-0000-0000-0000-000000000001');
UPDATE webhook_events SET org_id = '00000000-0000-0000-0000-000000000001';
UPDATE payment_attempts t SET org_id = COALESCE(
  (SELECT r.org_id FROM registers r WHERE r.id = t.register_id),
  (SELECT o.org_id FROM orders o WHERE o.id = t.order_id),
  (SELECT u.org_id FROM users u WHERE u.id = t.cashier_user_id), '00000000-0000-0000-0000-000000000001')
WHERE t.org_id IS NULL;

-- 3. NOT NULL and the context default on every table that carries org_id. A loop rather than a list,
-- so the fixed-UUID defaults from 026 onward and the missing ones (locations, registers) all go.
DO $$
DECLARE t TEXT;
BEGIN
  FOR t IN
    SELECT c.table_name FROM information_schema.columns c
      JOIN information_schema.tables b ON b.table_schema = c.table_schema AND b.table_name = c.table_name
     WHERE c.table_schema = 'public' AND c.column_name = 'org_id' AND b.table_type = 'BASE TABLE'
  LOOP
    EXECUTE format('ALTER TABLE %I ALTER COLUMN org_id SET NOT NULL', t);
    EXECUTE format('ALTER TABLE %I ALTER COLUMN org_id SET DEFAULT current_setting(''app.org_id'')::uuid', t);
  END LOOP;
END $$;

-- T-50's policies filter on org_id, so give each new column an index.
CREATE INDEX idx_api_keys_org ON api_keys (org_id);
CREATE INDEX idx_archived_customers_org ON archived_customers (org_id);
CREATE INDEX idx_archived_orders_org ON archived_orders (org_id);
CREATE INDEX idx_archived_quotes_org ON archived_quotes (org_id);
CREATE INDEX idx_customer_loyalty_org ON customer_loyalty (org_id);
CREATE INDEX idx_discount_usage_org ON discount_usage (org_id);
CREATE INDEX idx_employee_discounts_org ON employee_discounts (org_id);
CREATE INDEX idx_loyalty_programs_org ON loyalty_programs (org_id);
CREATE INDEX idx_loyalty_transactions_org ON loyalty_transactions (org_id);
CREATE INDEX idx_receipt_emails_org ON receipt_emails (org_id);
CREATE INDEX idx_refund_transactions_org ON refund_transactions (org_id);
CREATE INDEX idx_register_credentials_org ON register_credentials (org_id);
CREATE INDEX idx_register_overrides_org ON register_overrides (org_id);
CREATE INDEX idx_register_shifts_org ON register_shifts (org_id);
CREATE INDEX idx_tax_class_rates_org ON tax_class_rates (org_id);
CREATE INDEX idx_terminal_transactions_org ON terminal_transactions (org_id);
CREATE INDEX idx_user_roles_org ON user_roles (org_id);
CREATE INDEX IF NOT EXISTS idx_payment_attempts_org ON payment_attempts (org_id);

-- 4. Per-org uniques. users.email stays global: login is by email alone (docs/guides/multi-tenant.md).
ALTER TABLE roles          DROP CONSTRAINT roles_name_key,            ADD CONSTRAINT roles_org_name UNIQUE (org_id, name);
ALTER TABLE categories     DROP CONSTRAINT categories_name_key,       ADD CONSTRAINT categories_org_name UNIQUE (org_id, name);
ALTER TABLE discount_types DROP CONSTRAINT discount_types_code_key,   ADD CONSTRAINT discount_types_org_code UNIQUE (org_id, code);
ALTER TABLE promo_codes    DROP CONSTRAINT promo_codes_code_key,      ADD CONSTRAINT promo_codes_org_code UNIQUE (org_id, code);
ALTER TABLE returns        DROP CONSTRAINT returns_return_number_key, ADD CONSTRAINT returns_org_return_number UNIQUE (org_id, return_number);
ALTER TABLE store_credits  DROP CONSTRAINT store_credits_code_key,    ADD CONSTRAINT store_credits_org_code UNIQUE (org_id, code);
DROP INDEX idx_gift_cards_code_hash;
CREATE UNIQUE INDEX idx_gift_cards_code_hash ON gift_cards (org_id, code_hash);

-- 5. One settings row per org. `id` stays as a surrogate key; the default org keeps id 1.
ALTER TABLE settings DROP CONSTRAINT single_row;
ALTER TABLE settings ADD CONSTRAINT settings_org_key UNIQUE (org_id);
CREATE SEQUENCE settings_id_seq START 2 OWNED BY settings.id;
ALTER TABLE settings ALTER COLUMN id SET DEFAULT nextval('settings_id_seq');

-- 6. The same Stripe event id can reach two orgs on different accounts.
ALTER TABLE webhook_events DROP CONSTRAINT webhook_events_pkey, ADD PRIMARY KEY (org_id, id);

INSERT INTO schema_migrations (version, name) VALUES (56, '056_tenant_schema')
ON CONFLICT (version) DO NOTHING;

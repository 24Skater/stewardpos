-- Counterpart to the Postgres migration of the same number.
ALTER TABLE orders ADD COLUMN gift_card_sold_cents INTEGER NOT NULL DEFAULT 0;

INSERT INTO schema_migrations (version, name) VALUES (47, '047_gift_card_sales');

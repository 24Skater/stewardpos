-- Counterpart to the Postgres migration of the same number.
ALTER TABLE quote_items ADD COLUMN product_id TEXT;
ALTER TABLE quote_items ADD COLUMN variant_id TEXT;
ALTER TABLE quote_items ADD COLUMN modifier_option_ids TEXT;
ALTER TABLE quote_items ADD COLUMN notes TEXT;

INSERT INTO schema_migrations (version, name) VALUES (48, '048_quote_product_lines');

-- T-22: quote lines can be catalog products as well as services. Ids are kept without foreign keys
-- on purpose: a quote is a frozen record and must not block archiving or deleting a product later.
-- modifier_option_ids is a JSON array of option ids; the line is repriced from them on conversion.
ALTER TABLE quote_items ADD COLUMN IF NOT EXISTS product_id UUID;
ALTER TABLE quote_items ADD COLUMN IF NOT EXISTS variant_id UUID;
ALTER TABLE quote_items ADD COLUMN IF NOT EXISTS modifier_option_ids TEXT;
ALTER TABLE quote_items ADD COLUMN IF NOT EXISTS notes TEXT;

INSERT INTO schema_migrations (version, name) VALUES (48, '048_quote_product_lines')
ON CONFLICT (version) DO NOTHING;

-- Counterpart to the Postgres migration of the same number.
CREATE TABLE IF NOT EXISTS modifier_groups (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  name TEXT NOT NULL,
  default_min_selections INTEGER NOT NULL DEFAULT 0 CHECK (default_min_selections >= 0),
  default_max_selections INTEGER CHECK (default_max_selections IS NULL OR default_max_selections >= 1),
  default_is_required INTEGER NOT NULL DEFAULT 0,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS modifier_options (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  group_id TEXT NOT NULL REFERENCES modifier_groups(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  price_delta_cents INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_default INTEGER NOT NULL DEFAULT 0,
  sold_out INTEGER NOT NULL DEFAULT 0,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_modifier_options_group ON modifier_options(group_id);

CREATE TABLE IF NOT EXISTS product_modifier_groups (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  group_id TEXT NOT NULL REFERENCES modifier_groups(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  override_min INTEGER CHECK (override_min IS NULL OR override_min >= 0),
  override_max INTEGER CHECK (override_max IS NULL OR override_max >= 1),
  override_is_required INTEGER,
  UNIQUE (product_id, group_id)
);

CREATE TABLE IF NOT EXISTS order_item_modifiers (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  order_item_id TEXT NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
  option_id TEXT REFERENCES modifier_options(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  price_delta_cents INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_order_item_modifiers_item ON order_item_modifiers(order_item_id);

ALTER TABLE products ADD COLUMN sold_out INTEGER NOT NULL DEFAULT 0;

INSERT INTO schema_migrations (version, name) VALUES (43, '043_modifiers');

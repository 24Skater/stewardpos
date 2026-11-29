-- T-15: modifier groups and options, per-product bindings, and the options chosen on a sold line.
-- Deltas are integer cents. A NULL max means "no limit"; NULL overrides inherit the group default.
-- Groups and options are soft-deleted so a binding or a past sale never dangles.
CREATE TABLE IF NOT EXISTS modifier_groups (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  name VARCHAR(100) NOT NULL,
  default_min_selections INTEGER NOT NULL DEFAULT 0 CHECK (default_min_selections >= 0),
  default_max_selections INTEGER CHECK (default_max_selections IS NULL OR default_max_selections >= 1),
  default_is_required BOOLEAN NOT NULL DEFAULT FALSE,
  deleted_at TIMESTAMP
);

CREATE TABLE IF NOT EXISTS modifier_options (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  group_id UUID NOT NULL REFERENCES modifier_groups(id) ON DELETE CASCADE,
  name VARCHAR(100) NOT NULL,
  price_delta_cents BIGINT NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  sold_out BOOLEAN NOT NULL DEFAULT FALSE,
  deleted_at TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_modifier_options_group ON modifier_options(group_id);

CREATE TABLE IF NOT EXISTS product_modifier_groups (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  group_id UUID NOT NULL REFERENCES modifier_groups(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  override_min INTEGER CHECK (override_min IS NULL OR override_min >= 0),
  override_max INTEGER CHECK (override_max IS NULL OR override_max >= 1),
  override_is_required BOOLEAN,
  UNIQUE (product_id, group_id)
);

-- A snapshot, so a receipt survives later edits or removal of the option.
CREATE TABLE IF NOT EXISTS order_item_modifiers (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  order_item_id UUID NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
  option_id UUID REFERENCES modifier_options(id) ON DELETE SET NULL,
  name VARCHAR(100) NOT NULL,
  price_delta_cents BIGINT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_order_item_modifiers_item ON order_item_modifiers(order_item_id);

ALTER TABLE products ADD COLUMN IF NOT EXISTS sold_out BOOLEAN NOT NULL DEFAULT FALSE;

INSERT INTO schema_migrations (version, name) VALUES (43, '043_modifiers')
ON CONFLICT (version) DO NOTHING;

-- Counterpart to the Postgres migration of the same number. Timestamps are epoch milliseconds;
-- expected_at is 'YYYY-MM-DD' text.
CREATE TABLE IF NOT EXISTS vendors (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  external_source TEXT,
  external_id TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (org_id, external_source, external_id)
);

CREATE TABLE IF NOT EXISTS po_counters (
  org_id TEXT PRIMARY KEY DEFAULT '00000000-0000-0000-0000-000000000001',
  next_number INTEGER NOT NULL DEFAULT 1 CHECK (next_number >= 1)
);

CREATE TABLE IF NOT EXISTS purchase_orders (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  number INTEGER NOT NULL CHECK (number >= 1),
  vendor_id TEXT NOT NULL REFERENCES vendors(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'sent', 'partly_received', 'received', 'closed', 'cancelled')),
  expected_at TEXT,
  notes TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (org_id, number)
);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_status ON purchase_orders (status);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_vendor ON purchase_orders (vendor_id);

CREATE TABLE IF NOT EXISTS purchase_order_lines (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  po_id TEXT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  product_id TEXT NOT NULL,
  variant_id TEXT,
  qty_ordered INTEGER NOT NULL CHECK (qty_ordered > 0),
  qty_received INTEGER NOT NULL DEFAULT 0 CHECK (qty_received >= 0 AND qty_received <= qty_ordered),
  unit_cost_cents INTEGER NOT NULL CHECK (unit_cost_cents >= 0),
  external_source TEXT,
  external_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_po_lines_po ON purchase_order_lines (po_id);

ALTER TABLE product_variants ADD COLUMN unit_cost_cents INTEGER;

INSERT INTO schema_migrations (version, name) VALUES (52, '052_purchase_orders');

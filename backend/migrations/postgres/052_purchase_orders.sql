-- T-30: vendors, purchase orders and receiving. Money is integer cents.
--
-- Product and variant ids on lines carry no foreign key, like invoice lines: deleting a product or
-- resetting the catalog must never be blocked by an old purchase order. Receiving re-checks that the
-- variant still exists. po_counters is bumped in the same transaction as the PO insert, so PO numbers
-- are sequential and gap-free (the invoice_counters pattern).
CREATE TABLE IF NOT EXISTS vendors (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  name VARCHAR(255) NOT NULL,
  email VARCHAR(255),
  phone VARCHAR(50),
  external_source VARCHAR(50),
  external_id VARCHAR(100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT vendors_external UNIQUE (org_id, external_source, external_id)
);

CREATE TABLE IF NOT EXISTS po_counters (
  org_id UUID PRIMARY KEY DEFAULT '00000000-0000-0000-0000-000000000001',
  next_number BIGINT NOT NULL DEFAULT 1 CHECK (next_number >= 1)
);

CREATE TABLE IF NOT EXISTS purchase_orders (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  number BIGINT NOT NULL CHECK (number >= 1),
  vendor_id UUID NOT NULL REFERENCES vendors(id) ON DELETE RESTRICT,
  status VARCHAR(16) NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'sent', 'partly_received', 'received', 'closed', 'cancelled')),
  expected_at DATE,
  notes TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT purchase_orders_org_number UNIQUE (org_id, number)
);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_status ON purchase_orders (status);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_vendor ON purchase_orders (vendor_id);

CREATE TABLE IF NOT EXISTS purchase_order_lines (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  po_id UUID NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  product_id UUID NOT NULL,
  variant_id UUID,
  qty_ordered INTEGER NOT NULL CHECK (qty_ordered > 0),
  -- The database refuses an over-receive even if the application ever fails to.
  qty_received INTEGER NOT NULL DEFAULT 0 CHECK (qty_received >= 0 AND qty_received <= qty_ordered),
  unit_cost_cents BIGINT NOT NULL CHECK (unit_cost_cents >= 0),
  external_source VARCHAR(50),
  external_id VARCHAR(100)
);
CREATE INDEX IF NOT EXISTS idx_po_lines_po ON purchase_order_lines (po_id);

-- Last received cost per variant (not an average); NULL until the first receive or a manual entry.
ALTER TABLE product_variants
  ADD COLUMN IF NOT EXISTS unit_cost_cents BIGINT CHECK (unit_cost_cents IS NULL OR unit_cost_cents >= 0);

INSERT INTO schema_migrations (version, name) VALUES (52, '052_purchase_orders')
ON CONFLICT (version) DO NOTHING;

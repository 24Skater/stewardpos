-- T-23: invoices. Money is integer cents. An invoice is a frozen record: its lines, totals and
-- payments are never recomputed from the catalog after creation.
--
-- Foreign keys to customers, quotes, orders, users, registers and drawer sessions are SET NULL so an
-- invoice outlives whatever it points at and never blocks a customer hard-delete or a reset.
-- Product, variant and service ids on lines carry no foreign key for the same reason.
--
-- invoice_counters holds the next invoice number per org. It is bumped in the same transaction as
-- the invoice insert (and so row-locked until commit), which makes numbers sequential and gap-free.
CREATE TABLE IF NOT EXISTS invoice_counters (
  org_id UUID PRIMARY KEY DEFAULT '00000000-0000-0000-0000-000000000001',
  next_number BIGINT NOT NULL DEFAULT 1 CHECK (next_number >= 1)
);

CREATE TABLE IF NOT EXISTS invoices (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  number BIGINT NOT NULL CHECK (number >= 1),
  customer_id UUID REFERENCES customers(id) ON DELETE SET NULL,
  quote_id UUID REFERENCES quotes(id) ON DELETE SET NULL,
  status VARCHAR(12) NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'sent', 'partly_paid', 'paid', 'void', 'overdue')),
  issue_date DATE NOT NULL,
  due_date DATE NOT NULL,
  subtotal_cents BIGINT NOT NULL CHECK (subtotal_cents >= 0),
  tax_cents BIGINT NOT NULL CHECK (tax_cents >= 0),
  total_cents BIGINT NOT NULL CHECK (total_cents >= 0),
  -- The database refuses an over-payment even if the application ever fails to.
  paid_cents BIGINT NOT NULL DEFAULT 0 CHECK (paid_cents >= 0 AND paid_cents <= total_cents),
  notes TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT invoices_org_number UNIQUE (org_id, number)
);
-- One invoice per quote.
CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_quote ON invoices (quote_id) WHERE quote_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_invoices_status_due ON invoices (status, due_date);
CREATE INDEX IF NOT EXISTS idx_invoices_customer ON invoices (customer_id);

CREATE TABLE IF NOT EXISTS invoice_lines (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  service_id UUID,
  product_id UUID,
  variant_id UUID,
  modifier_option_ids TEXT,
  notes TEXT,
  description VARCHAR(255) NOT NULL,
  quantity DECIMAL(10, 2) NOT NULL,
  unit_price_cents BIGINT NOT NULL,
  line_total_cents BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_invoice_lines_invoice ON invoice_lines (invoice_id);

-- Collections against an invoice, not sales: nothing here feeds sales or revenue reports.
-- A cash payment taken at a register with an open drawer carries that session so expected
-- drawer cash includes it (see getExpectedDrawerCash).
CREATE TABLE IF NOT EXISTS invoice_payments (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  method VARCHAR(10) NOT NULL CHECK (method IN ('cash', 'card', 'zelle', 'other')),
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  reference TEXT,
  order_id UUID REFERENCES orders(id) ON DELETE SET NULL,
  register_id UUID REFERENCES registers(id) ON DELETE SET NULL,
  drawer_session_id UUID REFERENCES cash_drawer_sessions(id) ON DELETE SET NULL,
  recorded_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_invoice_payments_invoice ON invoice_payments (invoice_id);
CREATE INDEX IF NOT EXISTS idx_invoice_payments_drawer ON invoice_payments (drawer_session_id) WHERE drawer_session_id IS NOT NULL;

INSERT INTO schema_migrations (version, name) VALUES (49, '049_invoices')
ON CONFLICT (version) DO NOTHING;

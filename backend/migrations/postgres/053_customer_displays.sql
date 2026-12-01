-- T-32: customer-facing displays. A display is a second device paired to one register. It has its own
-- credential (never a register token), stored hashed like register_credentials: a plain prefix to find
-- the row, a bcrypt hash to verify. The row is born as a pairing code and becomes a token on redemption.
-- Deleting a register removes its displays; deleting a user only clears who paired it.
CREATE TABLE IF NOT EXISTS customer_displays (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  register_id UUID NOT NULL REFERENCES registers(id) ON DELETE CASCADE,
  is_touch BOOLEAN NOT NULL DEFAULT FALSE,
  pairing_code_prefix VARCHAR(16) NOT NULL,
  pairing_code_hash VARCHAR(255) NOT NULL,
  pairing_expires_at TIMESTAMPTZ NOT NULL,
  token_prefix VARCHAR(32),
  token_hash VARCHAR(255),
  enrolled_at TIMESTAMPTZ,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ,
  revoked_by UUID REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_customer_displays_register ON customer_displays (register_id);
CREATE INDEX IF NOT EXISTS idx_customer_displays_pairing_prefix ON customer_displays (pairing_code_prefix);
CREATE INDEX IF NOT EXISTS idx_customer_displays_token_prefix ON customer_displays (token_prefix);

INSERT INTO schema_migrations (version, name) VALUES (53, '053_customer_displays')
ON CONFLICT (version) DO NOTHING;

-- Customer-facing displays: a second screen paired to one register with its own token. The token
-- may only read that register's cart stream and, on a touch display, send a tip choice.
-- Deliberately no UNIQUE on prefixes: lookup by prefix returns candidates and bcrypt decides.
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
CREATE INDEX IF NOT EXISTS idx_customer_displays_register ON customer_displays (org_id, register_id);
CREATE INDEX IF NOT EXISTS idx_customer_displays_pairing_prefix ON customer_displays (pairing_code_prefix);
CREATE INDEX IF NOT EXISTS idx_customer_displays_token_prefix ON customer_displays (token_prefix);

INSERT INTO schema_migrations (version, name) VALUES (53, '053_customer_displays')
ON CONFLICT (version) DO NOTHING;

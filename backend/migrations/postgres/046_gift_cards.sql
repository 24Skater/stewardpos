-- T-19: gift cards as a cents ledger. There is no balance column: a card's balance is always
-- SUM(gift_card_ledger.amount_cents) for the card, so it cannot drift from its history.
-- Only a SHA-256 hash of the code and its last four characters are stored, never the code.
--
-- amount_cents is SIGNED: issue and reload are positive; redeem, void and expire are negative;
-- adjust may be either sign. The CHECK below enforces that per kind.
CREATE TABLE IF NOT EXISTS gift_cards (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  code_hash CHAR(64) NOT NULL,
  last4 VARCHAR(4) NOT NULL,
  status VARCHAR(10) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'void', 'expired')),
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_gift_cards_code_hash ON gift_cards (code_hash);

CREATE TABLE IF NOT EXISTS gift_card_ledger (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  gift_card_id UUID NOT NULL REFERENCES gift_cards(id),
  kind VARCHAR(10) NOT NULL CHECK (kind IN ('issue', 'reload', 'redeem', 'void', 'expire', 'adjust')),
  amount_cents BIGINT NOT NULL,
  order_id UUID REFERENCES orders(id) ON DELETE SET NULL, -- the ledger outlives a deleted order or user
  actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT gift_card_ledger_sign CHECK (
    (kind IN ('issue', 'reload') AND amount_cents > 0)
    OR (kind IN ('redeem', 'void', 'expire') AND amount_cents < 0)
    OR (kind = 'adjust' AND amount_cents <> 0)
  )
);
CREATE INDEX IF NOT EXISTS idx_gift_card_ledger_card ON gift_card_ledger (gift_card_id);

INSERT INTO schema_migrations (version, name) VALUES (46, '046_gift_cards')
ON CONFLICT (version) DO NOTHING;

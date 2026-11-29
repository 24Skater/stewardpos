-- Counterpart to the Postgres migration of the same number. Timestamps are epoch milliseconds.
-- amount_cents is SIGNED: issue and reload positive; redeem, void and expire negative; adjust either.
CREATE TABLE IF NOT EXISTS gift_cards (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  code_hash TEXT NOT NULL,
  last4 TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'void', 'expired')),
  expires_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_gift_cards_code_hash ON gift_cards (code_hash);

CREATE TABLE IF NOT EXISTS gift_card_ledger (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  org_id TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001',
  gift_card_id TEXT NOT NULL REFERENCES gift_cards(id),
  kind TEXT NOT NULL CHECK (kind IN ('issue', 'reload', 'redeem', 'void', 'expire', 'adjust')),
  amount_cents INTEGER NOT NULL,
  order_id TEXT REFERENCES orders(id) ON DELETE SET NULL, -- the ledger outlives a deleted order or user
  actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  CHECK (
    (kind IN ('issue', 'reload') AND amount_cents > 0)
    OR (kind IN ('redeem', 'void', 'expire') AND amount_cents < 0)
    OR (kind = 'adjust' AND amount_cents <> 0)
  )
);
CREATE INDEX IF NOT EXISTS idx_gift_card_ledger_card ON gift_card_ledger (gift_card_id);

INSERT INTO schema_migrations (version, name) VALUES (46, '046_gift_cards');

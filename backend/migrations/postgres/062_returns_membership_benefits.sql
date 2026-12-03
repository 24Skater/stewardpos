-- T-66: returns give back membership benefits.
-- orders.membership_use remembers which free units a sale took (so a return knows what was free);
-- returns.benefits_restored is the once-per-return claim (NULL until the return has been settled);
-- the ledger gains a 'refund' kind linked to the return, one per return.
ALTER TABLE orders ADD COLUMN membership_use JSONB;
ALTER TABLE returns ADD COLUMN benefits_restored JSONB;

ALTER TABLE membership_credit_ledger DROP CONSTRAINT membership_credit_ledger_kind_check;
ALTER TABLE membership_credit_ledger ADD CONSTRAINT membership_credit_ledger_kind_check CHECK (kind IN ('grant', 'spend', 'refund'));
ALTER TABLE membership_credit_ledger ADD COLUMN return_id UUID REFERENCES returns(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX membership_credit_refund_return ON membership_credit_ledger (org_id, return_id) WHERE kind = 'refund';

INSERT INTO schema_migrations (version, name) VALUES (62, '062_returns_membership_benefits')
ON CONFLICT (version) DO NOTHING;

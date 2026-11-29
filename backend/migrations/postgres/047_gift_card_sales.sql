-- T-20: gift cards sold in an order. total_cents includes the sale; reports subtract it (as they
-- do tips) because a card sold is a liability, not revenue. Revenue is recognized when it is redeemed.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS gift_card_sold_cents BIGINT NOT NULL DEFAULT 0;

INSERT INTO schema_migrations (version, name) VALUES (47, '047_gift_card_sales')
ON CONFLICT (version) DO NOTHING;

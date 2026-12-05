# T-26 Loyalty port: internal, external, off

Tier: sonnet. Review: Y (discounts touch money). Branch: feat/T-26-loyalty. Depends: T-01, T-11.

## Files
- New `backend/src/loyalty/LoyaltyPort.ts` (`lookup(customer)`, `earn(order)`, `redeem(customer, points) -> discountCents`), `InternalLoyalty.ts` using existing tables `loyalty_programs`, `customer_loyalty`, `loyalty_transactions` (migration 004; check columns there first), `OffLoyalty.ts` / `ExternalLoyalty.ts` (both no-ops; external stores `customers.external_loyalty_id`).
- Factory by `providerFor(settings, 'loyalty')`.
- Order transaction: earn on net sales excluding tax, tips, gift-card sales; redeem enters as discount source `loyalty` (already in the `discountSource` enum in `discounts.ts` line 123), applied before tax.
- Optional expiry `loyaltyPointsExpireMonths` via a daily `startJob`.
- Returns reverse earned points proportionally.
- Events: `loyalty.earned`, `loyalty.redeemed`.

## Tests
Earn and redeem math; external and off modes never write `loyalty_transactions`; redeem cannot exceed balance; refund reverses.

## Pre-step findings (migration 004, money columns per 037)
- `loyalty_programs`: name, description, `points_per_dollar` and `points_redemption_rate` (DECIMAL, points that equal $1), `min_points_redemption`, `tiers` JSON `[{name, minPoints, multiplier}]`, `excluded_categories`, `is_active`. No `org_id`.
- `customer_loyalty`: customer_id, program_id (unique pair), `current_points`, `lifetime_points`, `current_tier`, `last_earn_at`, `last_redeem_at`. Balance lives here; `loyalty_transactions` is the history.
- `loyalty_transactions`: customer_loyalty_id, order_id (plain FK), `transaction_type` earn|redeem|adjust|expire, signed `points`, `order_total_cents`, `discount_amount_cents`, processed_by.
- `orders` has no `customer_id` (only `customer_email`), so checkout takes `loyalty: { customerId, redeemPoints? }` and the order link is `loyalty_transactions.order_id`.
- `customers.external_loyalty_id` did not exist; migration 050 adds it, plus a unique (order_id, type) index for earn and redeem so a retry cannot double-post.
- Not implemented: `excluded_categories` (earning ignores it), per-batch expiry (whole balance of idle accounts expires), restoring redeemed points on refund.
- Redemption is debited inside `createOrder` in both adapters (like gift-card redemption), on the order's own client, so a refused debit rolls the whole sale back with a 409 `LOYALTY_INSUFFICIENT_POINTS`. Only the earn and the `discount_usage` row happen after commit.

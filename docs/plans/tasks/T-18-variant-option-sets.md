# T-18 Generic option sets on variants

Tier: sonnet. Review: N. Branch: feat/T-18-option-sets.

## Pre-step
Grep `product_variants` in `001_initial_schema.sql` and the variants route; note how size and color are stored; write it here.

Findings:
- `product_variants` (001) stores `size` and `color` as two plain nullable columns (VARCHAR(50) in Postgres, TEXT in SQLite) on the variant row. There is no option table. Later migrations added `org_id` (014), `low_stock_threshold` (013) and `*_cents` price columns (035).
- Writes: `POST /api/products` (nested `variants`), `POST /api/products/:id/variants` and `PUT /api/products/:id/variants/:variantId` in `routes/products.ts`, validated by `variantSchema` / `createVariantSchema` / `updateVariantSchema`, then `createProduct` / `createVariant` / `updateVariant` in both adapters. Update COALESCEs, so a missing size/color leaves the stored value.
- Reads: `getAllProducts` / `getProductById` (Postgres `json_agg` of `json_build_object`, SQLite per-product `SELECT *`), ordered by `size, color, sku`; `mapVariantRow` publishes `size`/`color`. `order_items` snapshots `size`/`color` text, so orders are unaffected.
- Client: `ProductVariant.size/color` in `src/lib/api/types.ts`; `VariantPicker.tsx` hard-coded one Size and one Color group; `POS.tsx handleProductClick` decided "needs a picker" from distinct sizes/colors.
- Migration number is 045 (siblings hold 043/044); the plan's 040 was taken by tips.
- Design: `variant_option_types(product_id, name, sort_order)` unique per product, `variant_option_values(variant_id, type_id, value)`; the backfill is idempotent SQL; `size`/`color` columns remain and are written whenever an option typed Size/Color (case-insensitive) is saved.

## Files
- Migration `040_variant_options.sql`: `variant_option_types(id, org_id, product_id, name, sort_order)`, `variant_option_values(variant_id, type_id, value)`. Backfill existing size and color into rows; keep the old columns readable.
- Variants route and `VariantPicker.tsx`: render any option types.

## Tests
Backfill keeps existing variants selectable; a "Flavor" type works end to end.

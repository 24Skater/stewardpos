import { centsToDollars, type DbRow } from './types';

/** A quote_items row as the API shape; shared so SQLite and Postgres cannot drift. */
export function quoteItemFromRow(row: DbRow): DbRow {
  return {
    id: row.id,
    quoteId: row.quote_id,
    serviceId: row.service_id,
    serviceName: row.service_name,
    productId: row.product_id ?? undefined,
    variantId: row.variant_id ?? undefined,
    modifierOptionIds: row.modifier_option_ids ? JSON.parse(row.modifier_option_ids) : undefined,
    notes: row.notes ?? undefined,
    description: row.description,
    quantity: Number(row.quantity),
    unitPrice: centsToDollars(row.unit_price_cents),
    lineTotal: centsToDollars(row.line_total_cents),
  };
}

/** The product-line columns of a quote item, in INSERT order: product_id, variant_id, modifier_option_ids, notes. */
export function quoteItemProductColumns(item: DbRow): [unknown, unknown, string | null, unknown] {
  const ids = Array.isArray(item.modifierOptionIds) && item.modifierOptionIds.length > 0 ? item.modifierOptionIds : null;
  return [item.productId ?? null, item.variantId ?? null, ids && JSON.stringify(ids), item.notes ?? null];
}

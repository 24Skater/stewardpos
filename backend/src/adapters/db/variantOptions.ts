export interface VariantOptionInput {
  type: string;
  value: string;
}

/** Option types whose value is mirrored into the legacy product_variants column. */
const LEGACY_COLUMNS = { size: 'Size', color: 'Color' } as const;

export interface NormalizedVariantOptions {
  options: VariantOptionInput[];
  size: string | null;
  color: string | null;
}

/**
 * Merge the legacy `size`/`color` fields and the generic `options` list into one list, and derive
 * the legacy column values back out of it. An explicit option wins over the legacy field of the
 * same type; type names match case-insensitively so "size" and "Size" are one type.
 */
export function normalizeVariantOptions(variant: Record<string, unknown>): NormalizedVariantOptions {
  const byType = new Map<string, VariantOptionInput>();
  for (const [field, type] of Object.entries(LEGACY_COLUMNS)) {
    const value = variant[field];
    if (typeof value === 'string' && value !== '') byType.set(type.toLowerCase(), { type, value });
  }
  const given = Array.isArray(variant.options) ? (variant.options as VariantOptionInput[]) : [];
  for (const option of given) {
    const key = option.type.toLowerCase();
    const canonical = Object.values(LEGACY_COLUMNS).find((t) => t.toLowerCase() === key);
    byType.set(key, { type: canonical ?? option.type, value: option.value });
  }

  return {
    options: [...byType.values()],
    size: byType.get('size')?.value ?? null,
    color: byType.get('color')?.value ?? null,
  };
}

/** Wire shape of one option on a variant, sorted by the caller via sortOrder. */
export interface VariantOptionRow {
  type: string;
  value: string;
  sortOrder: number;
}

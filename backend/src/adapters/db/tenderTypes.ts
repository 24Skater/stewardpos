import type { DbRow } from './types';

/** Whether the cashier is asked for a reference (confirmation or check number) on a custom tender (T-68). */
export type ReferenceMode = 'none' | 'optional' | 'required';

export interface TenderType {
  id: string;
  name: string;
  enabled: boolean;
  sortOrder: number;
  referenceMode: ReferenceMode;
  /** What the register calls the reference box, for example "Check #". */
  referenceLabel: string | null;
}

export interface NewTenderType {
  name: string;
  enabled: boolean;
  referenceMode: ReferenceMode;
  referenceLabel: string | null;
}

export type TenderTypePatch = Partial<NewTenderType & { sortOrder: number }>;

export const TENDER_TYPE_COLUMNS = 'id, name, enabled, sort_order, reference_mode, reference_label';

export function tenderTypeFromRow(r: DbRow): TenderType {
  return {
    id: String(r.id),
    name: String(r.name),
    enabled: r.enabled === true || r.enabled === 1,
    sortOrder: Number(r.sort_order),
    referenceMode: r.reference_mode as ReferenceMode,
    referenceLabel: r.reference_label == null ? null : String(r.reference_label),
  };
}

/** What a delete did: an unused type goes, a used one stays (disable it instead), an unknown id is missing. */
export type TenderTypeDeletion = 'deleted' | 'in_use' | 'missing';

/** The journal and payment-mix source for a custom payment: stable across renames, unlike the name. */
export const CUSTOM_REF_PREFIX = 'custom:';

/** The columns a patch sets, in a fixed order; a key left out of the patch is left alone, a null label clears it. */
export function tenderTypePatchColumns(patch: TenderTypePatch): Array<[string, string | number | boolean | null]> {
  const columns: Array<[string, string | number | boolean | null | undefined]> = [
    ['name', patch.name],
    ['enabled', patch.enabled],
    ['sort_order', patch.sortOrder],
    ['reference_mode', patch.referenceMode],
    ['reference_label', patch.referenceLabel],
  ];
  return columns.filter((c): c is [string, string | number | boolean | null] => c[1] !== undefined);
}

/** The label a payment `p` is reported under: a custom tender by the name it was rung under, others by method. */
export const TENDER_LABEL_SQL = "CASE WHEN p.method = 'custom' THEN COALESCE(p.tender_name, 'custom') WHEN LOWER(p.method) = 'zelle' THEN 'Zelle' ELSE LOWER(p.method) END";

/** The same label for an order that predates the payments table and only has its own method text. */
export const ORDER_METHOD_LABEL_SQL = "CASE WHEN LOWER(o.payment_method) = 'zelle' THEN 'Zelle' ELSE LOWER(o.payment_method) END";

/** One tender's takings over a drawer session, by the name the sale was rung under. */
export interface TenderTotal {
  name: string;
  count: number;
  amountCents: number;
}

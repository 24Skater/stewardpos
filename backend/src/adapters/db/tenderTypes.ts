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
  /** A line shown to the cashier beside the type's button, for example "Send to 555-0100". Not on receipts. */
  cashierNote: string | null;
}

export interface NewTenderType {
  name: string;
  enabled: boolean;
  referenceMode: ReferenceMode;
  referenceLabel: string | null;
  cashierNote?: string | null;
}

export type TenderTypePatch = Partial<NewTenderType & { sortOrder: number }>;

export const TENDER_TYPE_COLUMNS = 'id, name, enabled, sort_order, reference_mode, reference_label, cashier_note';

export function tenderTypeFromRow(r: DbRow): TenderType {
  return {
    id: String(r.id),
    name: String(r.name),
    enabled: r.enabled === true || r.enabled === 1,
    sortOrder: Number(r.sort_order),
    referenceMode: r.reference_mode as ReferenceMode,
    referenceLabel: r.reference_label == null ? null : String(r.reference_label),
    cashierNote: r.cashier_note == null ? null : String(r.cashier_note),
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
    ['cashier_note', patch.cashierNote],
  ];
  return columns.filter((c): c is [string, string | number | boolean | null] => c[1] !== undefined);
}

/** The payment type a legacy method (a payment with no type id) belongs to, by the type's `legacy_method`. */
const legacyTypeId = (method: string) => `(SELECT lt.id FROM tender_types lt WHERE lt.legacy_method = LOWER(${method}))`;

/** A method with no payment type to fold into reads as its own lowercase name; the older Zelle keeps its capital. */
const plainLabel = (method: string, snapshot: string) =>
  `CASE WHEN ${method} = 'custom' THEN COALESCE(${snapshot}, 'custom') WHEN LOWER(${method}) = 'zelle' THEN 'Zelle' ELSE LOWER(${method}) END`;

/**
 * How a payment `p` is grouped in reports: by its payment type (a custom payment by its type id, a legacy row whose
 * method is a type's `legacy_method` folded into that type), else by method. The label is the type's current name,
 * so a rename never splits a line; the name saved on the payment stays for receipts and history.
 */
export const TENDER_GROUP_SQL = {
  key: `COALESCE(CAST(COALESCE(p.tender_type_id, ${legacyTypeId('p.method')}) AS TEXT), ${plainLabel('p.method', 'p.tender_name')})`,
  label: `COALESCE((SELECT t.name FROM tender_types t WHERE t.id = COALESCE(p.tender_type_id, ${legacyTypeId('p.method')})), ${plainLabel('p.method', 'p.tender_name')})`,
};

/** The same grouping for an order from before the payments table, which only has its method text. */
export const ORDER_GROUP_SQL = {
  key: `COALESCE(CAST(${legacyTypeId('o.payment_method')} AS TEXT), ${plainLabel('o.payment_method', 'NULL')})`,
  label: `COALESCE((SELECT t.name FROM tender_types t WHERE t.id = ${legacyTypeId('o.payment_method')}), ${plainLabel('o.payment_method', 'NULL')})`,
};

/** One tender's takings over a drawer session, by the name the sale was rung under. */
export interface TenderTotal {
  name: string;
  count: number;
  amountCents: number;
}

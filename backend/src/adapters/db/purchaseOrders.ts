import { ConflictError, ValidationError } from '../../utils/errors';
import type { DbRow } from './types';
import type { MarginRow } from './reports.types';

/**
 * Purchase order shapes and rules both adapters share, so SQLite and Postgres cannot disagree about
 * what is refused. Everything here is integer cents and none of it touches the database: the adapters
 * apply these while they hold the purchase order's row lock.
 */

export const PO_ORG_ID = '00000000-0000-0000-0000-000000000001';

export type PoStatus = 'draft' | 'sent' | 'partly_received' | 'received' | 'closed' | 'cancelled';
/** Statuses reached by an explicit action; `partly_received` and `received` come only from receiving. */
export type PoAction = 'sent' | 'cancelled' | 'closed';

/** Which statuses each action may start from. Cancelling is only possible while nothing was received. */
const ACTION_FROM: Record<PoAction, readonly PoStatus[]> = {
  sent: ['draft'],
  cancelled: ['draft', 'sent'],
  closed: ['sent', 'partly_received', 'received'],
};

const RECEIVABLE: readonly PoStatus[] = ['sent', 'partly_received'];

export interface Vendor {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  externalSource: string | null;
  externalId: string | null;
}

export interface NewVendor {
  name: string;
  email?: string | null;
  phone?: string | null;
  externalSource?: string | null;
  externalId?: string | null;
}

export interface PurchaseOrderLine {
  id: string;
  position: number;
  productId: string;
  variantId: string | null;
  qtyOrdered: number;
  qtyReceived: number;
  unitCostCents: number;
  externalSource: string | null;
  externalId: string | null;
  /** Joined for display; null when the product was deleted after ordering. */
  productName: string | null;
  sku: string | null;
}

export interface NewPurchaseOrderLine {
  productId: string;
  variantId?: string | null;
  qtyOrdered: number;
  unitCostCents: number;
  externalSource?: string | null;
  externalId?: string | null;
}

export interface PurchaseOrder {
  id: string;
  number: number;
  /** `PO-000123`. Only the integer is stored. */
  displayNumber: string;
  vendorId: string;
  vendorName: string;
  status: PoStatus;
  /** `YYYY-MM-DD`. */
  expectedAt: string | null;
  notes: string | null;
  createdAt: number;
}

export interface PurchaseOrderDetail extends PurchaseOrder {
  lines: PurchaseOrderLine[];
  totalCents: number;
}

export interface NewPurchaseOrder {
  vendorId: string;
  expectedAt: string | null;
  notes: string | null;
  lines: NewPurchaseOrderLine[];
  actorId: string | null;
  nowMs: number;
}

/** Only a draft can change; `lines` replaces every line. */
export interface PurchaseOrderPatch {
  vendorId?: string;
  expectedAt?: string | null;
  notes?: string | null;
  lines?: NewPurchaseOrderLine[];
}

export interface PurchaseOrderFilter {
  status?: PoStatus;
  vendorId?: string;
}

export interface ReceiveLine {
  lineId: string;
  qty: number;
  unitCostCents?: number;
}

export interface ReceivePlanItem {
  line: PurchaseOrderLine;
  qty: number;
  unitCostCents: number;
}

export interface ReceivePlan {
  items: ReceivePlanItem[];
  status: 'partly_received' | 'received';
}

export interface ReceivedPurchaseOrder {
  purchaseOrder: PurchaseOrderDetail;
  receivedInFull: boolean;
}

export const poDisplayNumber = (n: number): string => `PO-${String(n).padStart(6, '0')}`;

export function vendorFromRow(r: DbRow): Vendor {
  return {
    id: r.id,
    name: r.name,
    email: r.email ?? null,
    phone: r.phone ?? null,
    externalSource: r.external_source ?? null,
    externalId: r.external_id ?? null,
  };
}

export function purchaseOrderFromRow(r: DbRow): PurchaseOrder {
  const number = Number(r.number);
  return {
    id: r.id,
    number,
    displayNumber: poDisplayNumber(number),
    vendorId: r.vendor_id,
    vendorName: r.vendor_name,
    status: r.status,
    expectedAt: r.expected_at ?? null,
    notes: r.notes ?? null,
    createdAt: new Date(r.created_at).getTime(),
  };
}

export function purchaseOrderLineFromRow(r: DbRow): PurchaseOrderLine {
  return {
    id: r.id,
    position: Number(r.position),
    productId: r.product_id,
    variantId: r.variant_id ?? null,
    qtyOrdered: Number(r.qty_ordered),
    qtyReceived: Number(r.qty_received),
    unitCostCents: Number(r.unit_cost_cents),
    externalSource: r.external_source ?? null,
    externalId: r.external_id ?? null,
    productName: r.product_name ?? null,
    sku: r.sku ?? null,
  };
}

/** Lines with the product name and variant SKU joined in, so no caller has to look them up. */
export const PO_LINES_SELECT = `SELECT l.*, p.name AS product_name, v.sku AS sku FROM purchase_order_lines l
  LEFT JOIN products p ON p.id = l.product_id LEFT JOIN product_variants v ON v.id = l.variant_id`;

export function withLines(po: PurchaseOrder, lines: PurchaseOrderLine[]): PurchaseOrderDetail {
  return { ...po, lines, totalCents: lines.reduce((sum, l) => sum + l.qtyOrdered * l.unitCostCents, 0) };
}

/** Webhook payload: ids and counts, cents on the wire like the other events. */
export function purchaseOrderEventPayload(po: PurchaseOrderDetail) {
  return {
    id: po.id,
    number: po.displayNumber,
    vendorId: po.vendorId,
    status: po.status,
    totalCents: po.totalCents,
    lines: po.lines.map((l) => ({
      productId: l.productId,
      variantId: l.variantId,
      qtyOrdered: l.qtyOrdered,
      qtyReceived: l.qtyReceived,
      unitCostCents: l.unitCostCents,
    })),
  };
}

/**
 * The variant a line stocks. A line may omit it only when the product has exactly one variant, so a
 * receive never has to guess which size or color arrived.
 */
export function resolveLineVariant(productVariantIds: string[], requested: string | null | undefined): string {
  if (productVariantIds.length === 0) throw new ValidationError('A purchase order line names a product that does not exist');
  if (requested) {
    if (!productVariantIds.includes(requested)) throw new ValidationError('The variant does not belong to that product');
    return requested;
  }
  if (productVariantIds.length > 1) throw new ValidationError('A product with several variants needs a variantId on its line');
  return productVariantIds[0];
}

export function assertEditable(po: PurchaseOrder): void {
  if (po.status !== 'draft') throw new ConflictError('Only a draft purchase order can be edited', 'PO_NOT_DRAFT');
}

export function assertAction(po: PurchaseOrder, action: PoAction): void {
  if (!ACTION_FROM[action].includes(po.status)) {
    throw new ConflictError(`A ${po.status.replace('_', ' ')} purchase order cannot become ${action}`, 'PO_BAD_STATUS');
  }
}

/**
 * Validates a receive against the locked lines and says what to write. Over-receiving a line (even
 * across two requests) is refused here and, as a backstop, by the lines' CHECK constraint.
 */
export function planReceive(po: PurchaseOrder, lines: PurchaseOrderLine[], requested: ReceiveLine[]): ReceivePlan {
  if (!RECEIVABLE.includes(po.status)) {
    throw new ConflictError(`A ${po.status.replace('_', ' ')} purchase order cannot receive stock`, 'PO_NOT_RECEIVABLE');
  }
  const byId = new Map(lines.map((l) => [l.id, l]));
  const seen = new Set<string>();
  const items = requested.map((r) => {
    const line = byId.get(r.lineId);
    if (!line) throw new ValidationError('A line does not belong to this purchase order');
    if (seen.has(r.lineId)) throw new ValidationError('A line can appear only once in a receive');
    seen.add(r.lineId);
    if (r.qty > line.qtyOrdered - line.qtyReceived) {
      throw new ConflictError('Cannot receive more than was ordered', 'PO_OVER_RECEIVE');
    }
    return { line, qty: r.qty, unitCostCents: r.unitCostCents ?? line.unitCostCents };
  });
  const received = new Map(items.map((i) => [i.line.id, i.qty]));
  const done = lines.every((l) => l.qtyReceived + (received.get(l.id) ?? 0) === l.qtyOrdered);
  return { items, status: done ? 'received' : 'partly_received' };
}

/** The vendor a variant was last ordered from, and at what cost. */
export interface LastPoVendor {
  variantId: string;
  vendorId: string;
  vendorName: string;
  unitCostCents: number;
}

/** Rows arrive newest PO first; the first row seen for a variant is its last vendor. */
export function lastVendorsFromRows(rows: DbRow[]): LastPoVendor[] {
  const seen = new Map<string, LastPoVendor>();
  for (const r of rows) {
    if (seen.has(r.variant_id)) continue;
    seen.set(r.variant_id, {
      variantId: r.variant_id,
      vendorId: r.vendor_id,
      vendorName: r.vendor_name,
      unitCostCents: Number(r.unit_cost_cents),
    });
  }
  return [...seen.values()];
}

export const marginRowFromRow = (r: DbRow): MarginRow => ({
  productId: String(r.product_id),
  name: String(r.name),
  quantity: Number(r.quantity ?? 0),
  revenueCents: Number(r.revenue_cents ?? 0),
  costedQuantity: Number(r.costed_quantity ?? 0),
  costedRevenueCents: Number(r.costed_revenue_cents ?? 0),
  costCents: Number(r.cost_cents ?? 0),
});

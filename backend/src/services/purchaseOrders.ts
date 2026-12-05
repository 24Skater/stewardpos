import db from './database';
import { audit } from './audit';
import { actorOf } from './giftCards';
import { toDollars } from './pricing';
import type { AuthRequest } from '../api/middleware/auth';
import type {
  NewPurchaseOrderLine,
  NewVendor,
  PoAction,
  PurchaseOrder,
  PurchaseOrderDetail,
  PurchaseOrderPatch,
  ReceiveLine,
  Vendor,
} from '../adapters/db/purchaseOrders';
import { NotFoundError } from '../utils/errors';

/**
 * Vendors and purchase orders. Everything stored is integer cents; responses publish dollars like
 * invoices do, and requests carry cents so a cost is never a float. Each write is audited after it
 * succeeds; the webhook events are written by the adapter inside the same transaction.
 */

export const vendorToWire = (v: Vendor) => v;

export function purchaseOrderToWire(po: PurchaseOrder) {
  return {
    id: po.id,
    number: po.number,
    displayNumber: po.displayNumber,
    vendorId: po.vendorId,
    vendorName: po.vendorName,
    status: po.status,
    expectedAt: po.expectedAt,
    notes: po.notes,
    createdAt: po.createdAt,
  };
}

export function purchaseOrderDetailToWire(po: PurchaseOrderDetail) {
  return {
    ...purchaseOrderToWire(po),
    total: toDollars(po.totalCents),
    lines: po.lines.map((l) => ({
      id: l.id,
      productId: l.productId,
      productName: l.productName,
      sku: l.sku,
      variantId: l.variantId,
      qtyOrdered: l.qtyOrdered,
      qtyReceived: l.qtyReceived,
      unitCost: toDollars(l.unitCostCents),
      lineTotal: toDollars(l.qtyOrdered * l.unitCostCents),
      externalSource: l.externalSource,
      externalId: l.externalId,
    })),
  };
}

export async function createVendor(req: AuthRequest, input: NewVendor): Promise<Vendor> {
  const vendor = await db.getAdapter().createVendor(input);
  await audit(req, { action: 'create', entity: 'vendor', entityId: vendor.id, after: { name: vendor.name } });
  return vendor;
}

export async function updateVendor(req: AuthRequest, id: string, patch: Partial<NewVendor>): Promise<Vendor> {
  const vendor = await db.getAdapter().updateVendor(id, patch);
  if (!vendor) throw new NotFoundError('Vendor');
  await audit(req, { action: 'update', entity: 'vendor', entityId: id, after: { name: vendor.name } });
  return vendor;
}

export async function createPurchaseOrder(
  req: AuthRequest,
  input: { vendorId: string; expectedAt: string | null; notes: string | null; lines: NewPurchaseOrderLine[] }
): Promise<PurchaseOrderDetail> {
  const po = await db.getAdapter().createPurchaseOrder({ ...input, actorId: actorOf(req), nowMs: Date.now() });
  await audit(req, {
    action: 'create',
    entity: 'purchase_order',
    entityId: po.id,
    after: { number: po.displayNumber, vendorId: po.vendorId, totalCents: po.totalCents },
  });
  return po;
}

export async function updatePurchaseOrder(req: AuthRequest, id: string, patch: PurchaseOrderPatch): Promise<PurchaseOrderDetail> {
  const po = await db.getAdapter().updatePurchaseOrder(id, patch);
  await audit(req, { action: 'update', entity: 'purchase_order', entityId: id, after: { totalCents: po.totalCents } });
  return po;
}

export async function transitionPurchaseOrder(req: AuthRequest, id: string, action: PoAction): Promise<PurchaseOrderDetail> {
  const po = await db.getAdapter().transitionPurchaseOrder(id, action);
  await audit(req, { action: 'update', entity: 'purchase_order', entityId: id, after: { status: po.status } });
  return po;
}

export async function receivePurchaseOrder(req: AuthRequest, id: string, lines: ReceiveLine[]) {
  const result = await db.getAdapter().receivePurchaseOrder(id, lines);
  await audit(req, {
    action: 'update',
    entity: 'purchase_order',
    entityId: id,
    after: { status: result.purchaseOrder.status, received: lines },
  });
  return result;
}

import db from './database';
import { priceCart, type PricedCart } from './cartPricing';
import { toCents, type ServiceLine } from './pricing';
import { ValidationError } from '../utils/errors';

/**
 * Pricing for documents (quotes, invoices): products and services in one tax pass.
 *
 * Products go through `priceCart`, the register's own function, and the services ride along into
 * the same `repriceOrder` call as `serviceLines`. Tax is therefore computed exactly once over the
 * whole document, so per-order rounding and rate grouping match a register sale of the same lines.
 *
 * A line carries identifiers and a quantity and nothing else. There is deliberately no open price
 * (register-gated), no gift card, and no client price or total: every figure comes from the catalog.
 * Lines are copied field by field below so an extra property on an object can never reach pricing.
 */

export interface ProductDocumentLine {
  productId: string;
  variantId?: string;
  modifierOptionIds?: string[];
  notes?: string;
  quantity: number;
}

/** `quantity` is units of the service's own unit type, so hours for an hourly service; may be fractional. */
export interface ServiceDocumentLine {
  serviceId: string;
  quantity: number;
}

export type DocumentLine = ProductDocumentLine | ServiceDocumentLine;

/** A priced line in the order it was requested; dollars, like every other API figure. */
export interface PricedDocumentLine {
  productId?: string;
  variantId?: string;
  serviceId?: string;
  modifierOptionIds?: string[];
  notes?: string;
  description: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
}

export interface PricedDocument extends PricedCart {
  lines: PricedDocumentLine[];
}

const isServiceLine = (line: DocumentLine): line is ServiceDocumentLine => 'serviceId' in line;

async function resolveService(line: ServiceDocumentLine): Promise<ServiceLine> {
  if (!(line.quantity > 0) || !Number.isFinite(line.quantity)) {
    throw new ValidationError('Service quantity must be greater than 0');
  }
  const service = await db.getAdapter().getServiceById(line.serviceId);
  if (!service || service.isActive === false) {
    throw new ValidationError(`Service ${line.serviceId} is no longer available`);
  }
  if (typeof service.basePrice !== 'number') {
    throw new ValidationError(`"${service.name}" has no price`);
  }
  const unitCents = toCents(service.basePrice);
  return {
    serviceId: line.serviceId,
    name: service.name,
    quantity: line.quantity,
    unitCents,
    lineCents: Math.round(unitCents * line.quantity),
  };
}

export async function priceDocument(lines: DocumentLine[]): Promise<PricedDocument> {
  if (lines.length === 0) throw new ValidationError('A document needs at least one line');

  const products = lines.filter((l): l is ProductDocumentLine => !isServiceLine(l));
  const services = await Promise.all(lines.filter(isServiceLine).map(resolveService));

  const priced = await priceCart(
    products.map(({ productId, variantId, modifierOptionIds, notes, quantity }) => ({
      productId,
      variantId,
      modifierOptionIds,
      notes,
      quantity,
    })),
    [],
    { mayGrantManualDiscount: false },
    { serviceLines: services }
  );

  // repriceOrder emits products then services, each in request order; put them back as requested.
  let productIndex = 0;
  let serviceIndex = products.length;
  const ordered = lines.map((line): PricedDocumentLine => {
    if (isServiceLine(line)) {
      const item = priced.items[serviceIndex++];
      return {
        serviceId: line.serviceId,
        description: item.nameSnapshot,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        lineTotal: item.lineTotal,
      };
    }
    const item = priced.items[productIndex++];
    return {
      productId: item.productId,
      variantId: item.variantId,
      modifierOptionIds: line.modifierOptionIds,
      notes: item.notes,
      description: item.nameSnapshot,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      lineTotal: item.lineTotal,
    };
  });

  return { ...priced, lines: ordered };
}

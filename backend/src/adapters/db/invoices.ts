import { ConflictError, ValidationError } from '../../utils/errors';
import type { DbRow } from './types';

/**
 * Invoice shapes and rules both adapters share, so SQLite and Postgres cannot disagree about what is
 * refused. Everything here is integer cents. The adapters apply these while they hold the invoice's
 * row lock; none of it reads or writes the database.
 */

export const INVOICE_ORG_ID = '00000000-0000-0000-0000-000000000001';

export type InvoiceStatus = 'draft' | 'sent' | 'partly_paid' | 'paid' | 'void' | 'overdue';
/** store_credit and gift_card are not accepted: they need ledger redemption (see docs/guides/quotes-invoices.md). */
export type InvoicePaymentMethod = 'cash' | 'card' | 'zelle' | 'other' | 'custom';

/** Statuses a new invoice may start in; the rest are reached by payments, voiding and the overdue job. */
export type InvoiceStartStatus = 'draft' | 'sent';

export interface Invoice {
  id: string;
  number: number;
  /** `INV-000123`. Only the integer is stored. */
  displayNumber: string;
  customerId: string | null;
  customerName: string | null;
  quoteId: string | null;
  status: InvoiceStatus;
  /** `YYYY-MM-DD`. */
  issueDate: string;
  dueDate: string;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  paidCents: number;
  balanceCents: number;
  notes: string | null;
  createdAt: number;
}

export interface InvoiceLine {
  id: string;
  position: number;
  serviceId: string | null;
  productId: string | null;
  variantId: string | null;
  modifierOptionIds: string[] | null;
  notes: string | null;
  description: string;
  quantity: number;
  unitPriceCents: number;
  lineTotalCents: number;
}

export interface InvoicePayment {
  id: string;
  invoiceId: string;
  method: InvoicePaymentMethod;
  amountCents: number;
  reference: string | null;
  /** The shop's payment type for a 'custom' payment, with its name as it stood then. */
  tenderTypeId: string | null;
  tenderName: string | null;
  orderId: string | null;
  registerId: string | null;
  drawerSessionId: string | null;
  recordedBy: string | null;
  createdAt: number;
}

export interface InvoiceDetail extends Invoice {
  lines: InvoiceLine[];
  payments: InvoicePayment[];
}

export interface NewInvoiceLine {
  serviceId?: string | null;
  productId?: string | null;
  variantId?: string | null;
  modifierOptionIds?: string[] | null;
  notes?: string | null;
  description: string;
  quantity: number;
  unitPriceCents: number;
  lineTotalCents: number;
}

/** A quote is copied inside the transaction, from the locked quote row; priced lines arrive already priced. */
export type InvoiceSource =
  | { kind: 'quote'; quoteId: string }
  | {
      kind: 'lines';
      customerId: string | null;
      lines: NewInvoiceLine[];
      subtotalCents: number;
      taxCents: number;
      totalCents: number;
    };

export interface NewInvoice {
  source: InvoiceSource;
  status: InvoiceStartStatus;
  issueDate: string;
  dueDate: string;
  notes: string | null;
  actorId: string | null;
  nowMs: number;
}

export interface CreatedInvoice {
  invoice: InvoiceDetail;
  /** True when converting moved the quote to `accepted`; false when it already was. */
  quoteAccepted: boolean;
}

export interface NewInvoicePayment {
  invoiceId: string;
  method: InvoicePaymentMethod;
  amountCents: number;
  reference: string | null;
  tenderTypeId?: string | null;
  tenderName?: string | null;
  registerId: string | null;
  /** Set only for a cash payment taken at a register whose drawer is open. */
  drawerSessionId: string | null;
  actorId: string | null;
  nowMs: number;
}

export interface RecordedInvoicePayment {
  invoice: Invoice;
  payment: InvoicePayment;
  paidInFull: boolean;
}

export interface InvoiceListFilter {
  status?: InvoiceStatus;
  customerId?: string;
  /** The integer shown as INV-000123. */
  number?: number;
}

export const formatInvoiceNumber = (n: number): string => `INV-${String(n).padStart(6, '0')}`;

export function invoiceFromRow(r: DbRow): Invoice {
  const totalCents = Number(r.total_cents);
  const paidCents = Number(r.paid_cents);
  return {
    id: String(r.id),
    number: Number(r.number),
    displayNumber: formatInvoiceNumber(Number(r.number)),
    customerId: r.customer_id ?? null,
    customerName: r.customer_name ?? null,
    quoteId: r.quote_id ?? null,
    status: r.status,
    issueDate: String(r.issue_date),
    dueDate: String(r.due_date),
    subtotalCents: Number(r.subtotal_cents),
    taxCents: Number(r.tax_cents),
    totalCents,
    paidCents,
    balanceCents: totalCents - paidCents,
    notes: r.notes ?? null,
    createdAt: new Date(r.created_at).getTime(),
  };
}

export function invoiceLineFromRow(r: DbRow): InvoiceLine {
  return {
    id: String(r.id),
    position: Number(r.position),
    serviceId: r.service_id ?? null,
    productId: r.product_id ?? null,
    variantId: r.variant_id ?? null,
    modifierOptionIds: r.modifier_option_ids ? JSON.parse(r.modifier_option_ids) : null,
    notes: r.notes ?? null,
    description: r.description,
    quantity: Number(r.quantity),
    unitPriceCents: Number(r.unit_price_cents),
    lineTotalCents: Number(r.line_total_cents),
  };
}

export function invoicePaymentFromRow(r: DbRow): InvoicePayment {
  return {
    id: String(r.id),
    invoiceId: String(r.invoice_id),
    method: r.method,
    amountCents: Number(r.amount_cents),
    reference: r.reference ?? null,
    tenderTypeId: r.tender_type_id ?? null,
    tenderName: r.tender_name ?? null,
    orderId: r.order_id ?? null,
    registerId: r.register_id ?? null,
    drawerSessionId: r.drawer_session_id ?? null,
    recordedBy: r.recorded_by ?? null,
    createdAt: new Date(r.created_at).getTime(),
  };
}

/** The line columns of a new line in INSERT order (after invoice_id and position). */
export function invoiceLineColumns(l: NewInvoiceLine): unknown[] {
  const ids = l.modifierOptionIds && l.modifierOptionIds.length > 0 ? JSON.stringify(l.modifierOptionIds) : null;
  return [
    l.serviceId ?? null,
    l.productId ?? null,
    l.variantId ?? null,
    ids,
    l.notes ?? null,
    l.description,
    l.quantity,
    l.unitPriceCents,
    l.lineTotalCents,
  ];
}

export interface QuoteForInvoice {
  customerId: string | null;
  status: string;
  notes: string | null;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
}

/** Reads the locked quote row; `expires_at` is a Date in Postgres and epoch ms in SQLite. */
export function quoteForInvoice(r: DbRow, nowMs: number): QuoteForInvoice {
  if (['rejected', 'cancelled', 'completed'].includes(r.status)) {
    throw new ConflictError(`A ${r.status} quote cannot be invoiced`, 'QUOTE_NOT_INVOICEABLE');
  }
  if (r.expires_at !== null && r.expires_at !== undefined && new Date(r.expires_at).getTime() <= nowMs) {
    throw new ConflictError('This quote has expired', 'QUOTE_EXPIRED');
  }
  const totalCents = Number(r.total_cents);
  if (!(totalCents > 0)) throw new ValidationError('There is nothing to invoice on a quote with no total');
  return {
    customerId: r.customer_id ?? null,
    status: r.status,
    notes: r.notes ?? null,
    subtotalCents: Number(r.subtotal_cents),
    taxCents: Number(r.tax_total_cents ?? 0),
    totalCents,
  };
}

export function assertInvoiceable(totalCents: number): void {
  if (!Number.isSafeInteger(totalCents) || totalCents <= 0) {
    throw new ValidationError('There is nothing to invoice: the total must be greater than zero');
  }
}

/**
 * The only gate on money coming in: positive whole cents, an invoice that is open, and never more
 * than the balance. Run after the row lock, against the balance as it stands once earlier payments
 * have committed, so two payments cannot both fit in the same remaining balance.
 */
export function assertPayable(inv: Pick<Invoice, 'status' | 'totalCents' | 'paidCents'>, amountCents: number): void {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
    throw new ValidationError('A payment must be a whole number of cents greater than zero');
  }
  if (inv.status === 'void') throw new ConflictError('This invoice is void', 'INVOICE_VOID');
  if (inv.status === 'paid') throw new ConflictError('This invoice is already paid', 'INVOICE_PAID');
  const balance = inv.totalCents - inv.paidCents;
  if (amountCents > balance) {
    throw new ValidationError(`That payment is more than the balance due (${balance} cents)`);
  }
}

export const statusAfterPayment = (totalCents: number, paidCents: number): InvoiceStatus =>
  paidCents >= totalCents ? 'paid' : 'partly_paid';

/** Only an invoice nothing has been paid against; void is final. */
export function assertVoidable(inv: Pick<Invoice, 'status' | 'paidCents'>, paymentCount: number): void {
  if (inv.status === 'void') throw new ConflictError('This invoice is already void', 'INVOICE_VOID');
  if (inv.paidCents > 0 || paymentCount > 0) {
    throw new ConflictError('An invoice with payments cannot be voided', 'INVOICE_HAS_PAYMENTS');
  }
}

/** What the `invoice.*` events carry. */
export function invoiceEventPayload(inv: Invoice, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: inv.id,
    number: inv.number,
    displayNumber: inv.displayNumber,
    customerId: inv.customerId,
    quoteId: inv.quoteId,
    status: inv.status,
    totalCents: inv.totalCents,
    paidCents: inv.paidCents,
    ...extra,
  };
}

import db from './database';
import { audit } from './audit';
import { actorOf } from './giftCards';
import { priceDocument, type DocumentLine } from './documentPricing';
import { toCents, toDollars } from './pricing';
import { resolveCustomTenders, validateTender } from './tender';
import { resolveCallerRegister } from '../api/middleware/registerContext';
import type { AuthRequest } from '../api/middleware/auth';
import type {
  Invoice,
  InvoiceDetail,
  InvoicePaymentMethod,
  InvoiceStartStatus,
  NewInvoiceLine,
  RecordedInvoicePayment,
} from '../adapters/db/invoices';
import { ConflictError, NotFoundError, ValidationError } from '../utils/errors';

/**
 * Invoices. Everything stored is integer cents; the API publishes dollars like quotes do
 * (`invoiceToWire`), and takes cents on the way in so a payment is never a float.
 *
 * Invoice payments are collections against an invoice, not sales: they live in their own table and
 * no sales or revenue report reads them.
 */

/** How often the server flips unpaid invoices past their due date to `overdue`. */
export const INVOICE_OVERDUE_SWEEP_MS = 24 * 60 * 60 * 1000;
/** Default payment terms when a request gives neither a due date nor a number of days. */
export const DEFAULT_DUE_DAYS = 30;

/** store_credit and gift_card need ledger redemption inside the same transaction; not offered here. */
export const INVOICE_PAYMENT_METHODS: readonly InvoicePaymentMethod[] = ['cash', 'card', 'zelle', 'other'];

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Today's date in the store's timezone as `YYYY-MM-DD`; an unknown zone falls back to UTC. */
export async function storeToday(nowMs: number = Date.now()): Promise<string> {
  const settings = (await db.getAdapter().getSettings()) as { timezone?: string } | null;
  return dateInZone(nowMs, settings?.timezone);
}

/** The calendar date of an instant in an IANA zone as `YYYY-MM-DD`; an unknown zone falls back to UTC. */
export function dateInZone(nowMs: number, timeZone?: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(nowMs));
  } catch {
    return new Date(nowMs).toISOString().slice(0, 10);
  }
}

/** The store's IANA zone from settings; blank or unknown means UTC wherever it is used. */
export async function storeTimezone(): Promise<string | undefined> {
  const settings = (await db.getAdapter().getSettings()) as { timezone?: string } | null;
  return settings?.timezone || undefined;
}

/** Milliseconds a zone is ahead of UTC at an instant; an unknown zone is UTC. */
function zoneOffsetMs(utcMs: number, timeZone?: string): number {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone || 'UTC', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(new Date(utcMs));
    const n = (type: string): number => Number(parts.find((p) => p.type === type)?.value);
    return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second')) - Math.floor(utcMs / 1000) * 1000;
  } catch {
    return 0;
  }
}

/** The instant a calendar day starts in the zone (local midnight); two passes honour a DST change. */
export function startOfDayInZone(date: string, timeZone?: string): number {
  const guess = Date.parse(`${date}T00:00:00.000Z`);
  return guess - zoneOffsetMs(guess - zoneOffsetMs(guess, timeZone), timeZone);
}

/**
 * Epoch-ms bounds for an inclusive range of store-local days: local midnight of `from` to the last
 * millisecond before local midnight after `to`. A day is 23 or 25 hours long where the clocks change.
 */
export function dayRangeMs(from: string, to: string, timeZone?: string): { from: number; to: number } {
  return { from: startOfDayInZone(from, timeZone), to: startOfDayInZone(addDays(to, 1), timeZone) - 1 };
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export interface InvoiceDates {
  dueDate?: string;
  dueDays?: number;
}

async function resolveDates(dates: InvoiceDates): Promise<{ issueDate: string; dueDate: string }> {
  const issueDate = await storeToday();
  const dueDate = dates.dueDate ?? addDays(issueDate, dates.dueDays ?? DEFAULT_DUE_DAYS);
  if (!DATE_ONLY.test(dueDate) || Number.isNaN(new Date(`${dueDate}T00:00:00Z`).getTime())) {
    throw new ValidationError('The due date must be a real date as YYYY-MM-DD');
  }
  if (dueDate < issueDate) throw new ValidationError('The due date cannot be before the issue date');
  return { issueDate, dueDate };
}

export interface CreateInvoiceOptions extends InvoiceDates {
  status?: InvoiceStartStatus;
  notes?: string;
}

async function auditCreate(req: AuthRequest, invoice: Invoice): Promise<void> {
  await audit(req, {
    action: 'create',
    entity: 'invoice',
    entityId: invoice.id,
    after: { number: invoice.displayNumber, quoteId: invoice.quoteId, totalCents: invoice.totalCents, status: invoice.status },
  });
}

/**
 * Converts a quote. The invoice honours the quote's frozen, server-priced figures (the customer
 * accepted that price); nothing is repriced. `depositCents` does not record a payment: it is returned
 * as the amount now due, for the caller to collect through `recordPayment`.
 */
export async function createFromQuote(
  req: AuthRequest,
  quoteId: string,
  options: CreateInvoiceOptions & { depositCents?: number } = {}
): Promise<{ invoice: InvoiceDetail; depositDueCents: number }> {
  const adapter = db.getAdapter();
  const dates = await resolveDates(options);
  if (options.depositCents !== undefined) {
    const quote = await adapter.getQuoteById(quoteId);
    if (!quote) throw new NotFoundError('Quote');
    if (options.depositCents > toCents(quote.total)) {
      throw new ValidationError('The deposit cannot be more than the quote total');
    }
  }
  const { invoice } = await adapter.createInvoice({
    source: { kind: 'quote', quoteId },
    status: options.status ?? 'draft',
    ...dates,
    notes: options.notes ?? null,
    actorId: actorOf(req),
    nowMs: Date.now(),
  });
  await auditCreate(req, invoice);
  return { invoice, depositDueCents: options.depositCents ?? 0 };
}

/** Lines in, server-priced lines out: client prices never reach here (see `documentPricing`). */
export async function createStandalone(
  req: AuthRequest,
  input: CreateInvoiceOptions & { customerId?: string; lines: DocumentLine[]; descriptions?: Array<string | undefined> }
): Promise<InvoiceDetail> {
  const adapter = db.getAdapter();
  if (input.customerId && !(await adapter.getCustomerById(input.customerId))) {
    throw new NotFoundError('Customer');
  }
  const dates = await resolveDates(input);
  const priced = await priceDocument(input.lines);
  const lines: NewInvoiceLine[] = priced.lines.map((line, i) => ({
    serviceId: line.serviceId,
    productId: line.productId,
    variantId: line.variantId,
    modifierOptionIds: line.modifierOptionIds,
    notes: line.notes,
    description: input.descriptions?.[i] ?? line.description,
    quantity: line.quantity,
    unitPriceCents: toCents(line.unitPrice),
    lineTotalCents: toCents(line.lineTotal),
  }));
  const { invoice } = await adapter.createInvoice({
    source: {
      kind: 'lines',
      customerId: input.customerId ?? null,
      lines,
      subtotalCents: toCents(priced.subtotal),
      taxCents: toCents(priced.taxTotal),
      totalCents: toCents(priced.total),
    },
    status: input.status ?? 'draft',
    ...dates,
    notes: input.notes ?? null,
    actorId: actorOf(req),
    nowMs: Date.now(),
  });
  await auditCreate(req, invoice);
  return invoice;
}

export interface PaymentInput {
  method: InvoicePaymentMethod | 'store_credit' | 'gift_card';
  amountCents: number;
  reference?: string;
  /** The shop's payment type, for method 'custom'. */
  tenderTypeId?: string;
}

const REGISTER_HEADERS = ['x-register-token', 'x-register-id'];

/**
 * A payment can be taken at a register. It carries one only when the request names it (the same
 * headers checkout uses), never by guessing a default: a back-office payment must not land in
 * somebody's till. A payment at a register with an open drawer is attached to that session, so the drawer
 * close lists it by tender; only cash is refused where the register takes none.
 */
async function registerContext(
  req: AuthRequest,
  method: InvoicePaymentMethod
): Promise<{ registerId: string | null; drawerSessionId: string | null }> {
  if (!REGISTER_HEADERS.some((name) => req.headers[name])) return { registerId: null, drawerSessionId: null };
  const register = await resolveCallerRegister(req);
  if (method === 'cash' && !register.acceptsCash) {
    throw new ConflictError(`Register ${register.displayCode} does not accept cash`);
  }
  const session = await db.getAdapter().getOpenDrawerSession(register.id);
  return { registerId: register.id, drawerSessionId: session?.id ?? null };
}

export async function recordPayment(
  req: AuthRequest,
  invoiceId: string,
  input: PaymentInput
): Promise<RecordedInvoicePayment> {
  if (input.method === 'store_credit' || input.method === 'gift_card') {
    throw new ValidationError('Store credit and gift cards cannot pay an invoice yet; take another tender');
  }
  const { method } = input;
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) {
    throw new ValidationError('A payment must be a whole number of cents greater than zero');
  }
  // The payment is its own tender: shape and reference checks only; the cap is the invoice balance.
  const dollars = toDollars(input.amountCents);
  const adapter = db.getAdapter();
  // A custom type goes through the same lookup as a sale: unknown, other-org or disabled is one 400, and the
  // type's reference rules apply. The name is snapshotted so a later rename leaves this payment's label alone.
  const [tender] = await resolveCustomTenders(adapter, [{ method, amount: dollars, reference: input.reference, tenderTypeId: input.tenderTypeId }], false);
  validateTender([tender], dollars);
  const before = await adapter.getInvoice(invoiceId);
  if (!before) throw new NotFoundError('Invoice');
  const register = await registerContext(req, method);
  const result = await adapter.recordInvoicePayment({
    invoiceId,
    method,
    amountCents: input.amountCents,
    reference: tender.reference || null,
    ...(method === 'custom' ? { tenderTypeId: tender.tenderTypeId, tenderName: tender.tenderName } : {}),
    ...register,
    actorId: actorOf(req),
    nowMs: Date.now(),
  });
  await audit(req, {
    action: 'create',
    entity: 'invoice',
    entityId: invoiceId,
    before: { status: before.status, paidCents: before.paidCents },
    after: {
      paymentId: result.payment.id,
      method,
      ...(method === 'custom' ? { tenderName: tender.tenderName } : {}),
      amountCents: input.amountCents,
      status: result.invoice.status,
      paidCents: result.invoice.paidCents,
      registerId: register.registerId,
    },
  });
  return result;
}

/** Only with zero payments; the adapter enforces that under the invoice's row lock. */
export async function voidInvoice(req: AuthRequest, invoiceId: string): Promise<Invoice> {
  const adapter = db.getAdapter();
  const before = await adapter.getInvoice(invoiceId);
  if (!before) throw new NotFoundError('Invoice');
  const invoice = await adapter.voidInvoice(invoiceId);
  await audit(req, {
    action: 'update',
    entity: 'invoice',
    entityId: invoiceId,
    before: { status: before.status },
    after: { status: invoice.status },
  });
  return invoice;
}

/** Daily job: sent or part-paid invoices past their due date with a balance become overdue. Idempotent. */
export async function markOverdue(nowMs: number = Date.now()): Promise<number> {
  return db.getAdapter().markInvoicesOverdue(await storeToday(nowMs));
}

/** The API shape: dollars, like quotes, plus the integer number and its display form. */
export function invoiceToWire(invoice: Invoice) {
  return {
    id: invoice.id,
    number: invoice.number,
    displayNumber: invoice.displayNumber,
    customerId: invoice.customerId,
    customerName: invoice.customerName,
    quoteId: invoice.quoteId,
    status: invoice.status,
    issueDate: invoice.issueDate,
    dueDate: invoice.dueDate,
    subtotal: toDollars(invoice.subtotalCents),
    taxTotal: toDollars(invoice.taxCents),
    total: toDollars(invoice.totalCents),
    paid: toDollars(invoice.paidCents),
    balanceDue: toDollars(invoice.balanceCents),
    notes: invoice.notes,
    createdAt: invoice.createdAt,
  };
}

export function invoiceDetailToWire(invoice: InvoiceDetail) {
  return {
    ...invoiceToWire(invoice),
    lines: invoice.lines.map((l) => ({
      id: l.id,
      serviceId: l.serviceId ?? undefined,
      productId: l.productId ?? undefined,
      variantId: l.variantId ?? undefined,
      modifierOptionIds: l.modifierOptionIds ?? undefined,
      notes: l.notes ?? undefined,
      description: l.description,
      quantity: l.quantity,
      unitPrice: toDollars(l.unitPriceCents),
      lineTotal: toDollars(l.lineTotalCents),
    })),
    payments: invoice.payments.map(paymentToWire),
  };
}

export function paymentToWire(p: InvoiceDetail['payments'][number]) {
  return {
    id: p.id,
    method: p.method,
    tenderTypeId: p.tenderTypeId,
    tenderName: p.tenderName,
    amount: toDollars(p.amountCents),
    reference: p.reference,
    registerId: p.registerId,
    createdAt: p.createdAt,
  };
}

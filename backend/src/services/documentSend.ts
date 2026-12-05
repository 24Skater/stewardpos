import db from './database';
import { audit } from './audit';
import { sendEmail, type EmailStatus } from './email';
import { renderTemplate } from './templates';
import { toCents } from './pricing';
import { storeTimezone } from './invoices';
import * as invoices from './invoices';
import {
  formatCents,
  invoicePdfData,
  loadBranding,
  pdfFilename,
  purchaseOrderPdfData,
  quoteNumber,
  quotePdfData,
  renderDocumentPdf,
  type PdfDocumentData,
  type QuoteDocument,
} from './documentPdf';
import type { AuthRequest } from '../api/middleware/auth';
import type { InvoiceDetail } from '../adapters/db/invoices';
import { ConflictError, NotFoundError, UnprocessableEntityError } from '../utils/errors';

/**
 * Download and email of quotes and invoices as PDFs.
 *
 * Status moves to `sent` only when the email service says `sent`. A console-logged, failed or switched-off
 * email leaves the document as it was, and the caller gets that status back to show.
 */

export type SendStatus = EmailStatus | 'suppressed';
interface SendOutcome {
  status: SendStatus;
  detail?: string;
}

export interface RenderedPdf {
  buffer: Buffer;
  filename: string;
}

interface Customer {
  name?: string | null;
  email?: string | null;
}

async function customerOf(customerId: string | null): Promise<Customer | null> {
  return customerId ? ((await db.getAdapter().getCustomerById(customerId)) as Customer | null) : null;
}

async function pdfOf(data: PdfDocumentData): Promise<RenderedPdf> {
  return { buffer: await renderDocumentPdf(data, await loadBranding()), filename: pdfFilename(data.number) };
}

async function loadInvoice(id: string): Promise<InvoiceDetail> {
  const invoice = await db.getAdapter().getInvoice(id);
  if (!invoice) throw new NotFoundError('Invoice');
  return invoice;
}

async function loadQuote(id: string): Promise<QuoteDocument & { status: string; customerId?: string | null; customerEmail?: string | null }> {
  const quote = await db.getAdapter().getQuoteById(id);
  if (!quote) throw new NotFoundError('Quote');
  return quote;
}

export async function invoicePdf(id: string): Promise<RenderedPdf> {
  const invoice = await loadInvoice(id);
  return pdfOf(invoicePdfData(invoice, await customerOf(invoice.customerId), await storeTimezone()));
}

export async function quotePdf(id: string): Promise<RenderedPdf> {
  const quote = await loadQuote(id);
  return pdfOf(quotePdfData(quote, await customerOf(quote.customerId ?? null), await storeTimezone()));
}

function requireEmail(customer: Customer | null): string {
  const email = customer?.email?.trim();
  if (!email) throw new UnprocessableEntityError('This customer has no email address; add one before sending');
  return email;
}

async function deliver(
  to: string,
  template: 'invoice' | 'quote' | 'purchase_order',
  vars: Record<string, string>,
  pdf: RenderedPdf
): Promise<SendOutcome> {
  const rendered = await renderTemplate(template, 'email', vars);
  if (!rendered.enabled) return { status: 'suppressed' };
  const result = await sendEmail({
    to,
    subject: rendered.subject,
    template,
    text: rendered.text,
    html: rendered.html,
    attachments: [{ filename: pdf.filename, content: pdf.buffer, contentType: 'application/pdf' }],
  });
  // The reason is surfaced only for a failure, e.g. "Email is not set up for this organization".
  return result.status === 'failed' ? { status: 'failed', detail: result.detail } : { status: result.status };
}

/**
 * Void is refused; anything else may be re-sent. Only a draft moves, and only on a delivered email.
 * Returns the invoice as stored after the send, so the response reflects the new status.
 */
export async function sendInvoice(req: AuthRequest, id: string): Promise<{ invoice: InvoiceDetail; emailStatus: SendStatus; emailDetail?: string }> {
  const before = await loadInvoice(id);
  if (before.status === 'void') throw new ConflictError('A void invoice cannot be sent', 'INVOICE_VOID');
  const customer = await customerOf(before.customerId);
  const to = requireEmail(customer);
  const pdf = await pdfOf(invoicePdfData(before, customer, await storeTimezone()));
  const { status: emailStatus, detail: emailDetail } = await deliver(
    to,
    'invoice',
    { number: before.displayNumber, customerName: customer?.name ?? '', total: formatCents(before.totalCents), dueDate: before.dueDate },
    pdf
  );
  if (emailStatus === 'sent' && before.status === 'draft') await db.getAdapter().markInvoiceSent(id);
  const invoice = await loadInvoice(id);
  await audit(req, {
    action: 'update',
    entity: 'invoice',
    entityId: id,
    before: { status: before.status },
    after: { status: invoice.status, emailStatus, sentTo: to },
  });
  return { invoice, emailStatus, emailDetail };
}

const UNSENDABLE_QUOTE = ['cancelled', 'rejected'];

/** Quote model: draft becomes sent on a delivered email; accepted or completed quotes can be re-sent unchanged. */
export async function sendQuote(req: AuthRequest, id: string) {
  const before = await loadQuote(id);
  if (UNSENDABLE_QUOTE.includes(before.status)) {
    throw new ConflictError(`A ${before.status} quote cannot be sent`, 'QUOTE_NOT_SENDABLE');
  }
  const customer = await customerOf(before.customerId ?? null);
  const to = requireEmail(customer);
  const pdf = await pdfOf(quotePdfData(before, customer, await storeTimezone()));
  const { status: emailStatus, detail: emailDetail } = await deliver(
    to,
    'quote',
    {
      number: quoteNumber(before.id),
      customerName: customer?.name ?? '',
      total: formatCents(toCents(before.total)),
      // UTC date on purpose, as on the PDF: a promise to the customer, possibly stored as a UTC-midnight instant.
      validUntil: before.expiresAt ? new Date(before.expiresAt).toISOString().slice(0, 10) : 'further notice',
    },
    pdf
  );
  if (emailStatus === 'sent' && before.status === 'draft') await db.getAdapter().updateQuoteStatus(id, 'sent');
  const quote = await loadQuote(id);
  await audit(req, {
    action: 'update',
    entity: 'quote',
    entityId: id,
    before: { status: before.status },
    after: { status: quote.status, emailStatus, sentTo: to },
  });
  return { quote, emailStatus, emailDetail };
}

export async function purchaseOrderPdf(id: string): Promise<RenderedPdf> {
  const po = await db.getAdapter().getPurchaseOrder(id);
  if (!po) throw new NotFoundError('Purchase order');
  return pdfOf(purchaseOrderPdfData(po, await db.getAdapter().getVendor(po.vendorId), await storeTimezone()));
}

/** Emails the PO PDF to the vendor. The status does not move: `send` is its own action. Cancelled orders are refused. */
export async function emailPurchaseOrder(req: AuthRequest, id: string): Promise<{ emailStatus: SendStatus; emailDetail?: string }> {
  const adapter = db.getAdapter();
  const po = await adapter.getPurchaseOrder(id);
  if (!po) throw new NotFoundError('Purchase order');
  if (po.status === 'cancelled') throw new ConflictError('A cancelled purchase order cannot be emailed', 'PO_CANCELLED');
  const vendor = await adapter.getVendor(po.vendorId);
  const to = vendor?.email?.trim();
  if (!to) throw new UnprocessableEntityError('This vendor has no email address; add one before sending');
  const pdf = await pdfOf(purchaseOrderPdfData(po, vendor, await storeTimezone()));
  const { status: emailStatus, detail: emailDetail } = await deliver(to, 'purchase_order', { number: po.displayNumber, supplierName: po.vendorName, total: formatCents(po.totalCents) }, pdf);
  await audit(req, { action: 'update', entity: 'purchase_order', entityId: id, after: { emailStatus, sentTo: to } });
  return { emailStatus, emailDetail };
}

export const invoiceSendToWire = (r: { invoice: InvoiceDetail; emailStatus: SendStatus; emailDetail?: string }) => ({
  ...invoices.invoiceDetailToWire(r.invoice),
  emailStatus: r.emailStatus,
  emailDetail: r.emailDetail,
});

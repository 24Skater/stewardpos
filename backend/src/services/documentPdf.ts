import PDFDocument from 'pdfkit';
import db from './database';
import { storage } from '../storage';
import { toCents } from './pricing';
import logger from '../utils/logger';
import { dateInZone } from './invoices';
import type { InvoiceDetail } from '../adapters/db/invoices';
import type { PurchaseOrderDetail, Vendor } from '../adapters/db/purchaseOrders';

/**
 * Server-side PDFs for quotes, invoices and (T-31) purchase orders.
 *
 * One renderer takes a neutral `PdfDocumentData`; each document kind has a small builder that maps its
 * stored cents into it. A purchase order adds a builder and a `kind`, nothing else. Every amount is
 * integer cents and is formatted exactly once, by `formatCents`.
 */

export type PdfDocumentKind = 'invoice' | 'quote' | 'purchase_order';

export interface PdfLine {
  description: string;
  quantity: number;
  unitPriceCents: number;
  totalCents: number;
}

export interface PdfDocumentData {
  kind: PdfDocumentKind;
  /** `INV-000042`; the PDF title and the download name. */
  number: string;
  /** Label and value pairs under the title, e.g. Issued, Due. */
  dates: Array<{ label: string; value: string }>;
  /** Who it is for: "Bill to" for an invoice or quote, "Supplier" for a purchase order. */
  party: { label: string; name: string | null; lines: string[] };
  lines: PdfLine[];
  subtotalCents: number;
  /** One row per tax rate when the document knows its rates; otherwise a single total. */
  taxLines: Array<{ label: string; cents: number }>;
  totalCents: number;
  payments?: Array<{ label: string; cents: number }>;
  balanceDueCents?: number;
  notes?: string | null;
}

export interface PdfBranding {
  storeName: string;
  addressLines: string[];
  /** PNG or JPEG bytes; anything else was dropped by `loadBranding`. */
  logo?: Buffer;
}

const TITLES: Record<PdfDocumentKind, string> = { invoice: 'INVOICE', quote: 'QUOTE', purchase_order: 'PURCHASE ORDER' };

export function formatCents(cents: number): string {
  const abs = Math.abs(cents);
  return `${cents < 0 ? '-' : ''}$${Math.floor(abs / 100).toLocaleString('en-US')}.${String(abs % 100).padStart(2, '0')}`;
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff]);

/** pdfkit embeds PNG and JPEG only; sniff the bytes rather than trusting an extension. */
export function isSupportedImage(bytes: Buffer): boolean {
  return bytes.subarray(0, 4).equals(PNG) || bytes.subarray(0, 3).equals(JPEG);
}

const UPLOAD_PATH = /^\/uploads\/([^/\\?#]+)\/([^/\\?#]+)$/;
const MAX_LOGO_BYTES = 2 * 1024 * 1024;

async function readStream(body: NodeJS.ReadableStream): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of body) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buf.length;
    if (size > MAX_LOGO_BYTES) return null;
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

/**
 * The logo bytes, or undefined. Only a `/uploads/<prefix>/<file>` URL is followed, and it is read through
 * the storage port, which refuses anything but a single plain path segment: no traversal, no other
 * directory, no remote URL. Missing, oversized, unsupported or unreadable all mean "no logo", never an error.
 */
export async function loadLogo(logoUrl: unknown): Promise<Buffer | undefined> {
  if (typeof logoUrl !== 'string') return undefined;
  const match = UPLOAD_PATH.exec(logoUrl);
  if (!match) return undefined;
  try {
    const found = await storage().get(match[1], match[2]);
    if (!found) return undefined;
    const bytes = await readStream(found.body);
    return bytes && isSupportedImage(bytes) ? bytes : undefined;
  } catch (error) {
    logger.warn('Could not read the logo for a PDF; rendering without it', error);
    return undefined;
  }
}

export async function loadBranding(): Promise<PdfBranding> {
  const s = ((await db.getAdapter().getSettings()) ?? {}) as Record<string, unknown>;
  const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  const cityLine = [text(s.storeCity), [text(s.storeState), text(s.storeZip)].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  return {
    storeName: text(s.storeName),
    addressLines: [text(s.storeAddress), cityLine].filter(Boolean),
    logo: await loadLogo(s.logoUrl),
  };
}

// ----- builders -----

/** A stored instant as the store's calendar day (UTC when no zone is given). */
const dateOnly = (ms: number | string | null | undefined, timeZone?: string): string => {
  if (ms === null || ms === undefined || ms === '') return '';
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? '' : dateInZone(date.getTime(), timeZone);
};

interface CustomerLike {
  name?: string | null;
  org?: string | null;
  email?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
}

export function customerParty(customer: CustomerLike | null, fallbackName: string | null): PdfDocumentData['party'] {
  const region = [customer?.state, customer?.zip].filter(Boolean).join(' ');
  const lines = [customer?.org, customer?.address, [customer?.city, region].filter(Boolean).join(', '), customer?.email]
    .filter((v): v is string => typeof v === 'string' && v.length > 0);
  return { label: 'Bill to', name: customer?.name ?? fallbackName, lines };
}

const taxLinesOf = (taxCents: number): PdfDocumentData['taxLines'] => (taxCents > 0 ? [{ label: 'Tax', cents: taxCents }] : []);

export function invoicePdfData(invoice: InvoiceDetail, customer: CustomerLike | null, timeZone?: string): PdfDocumentData {
  return {
    kind: 'invoice',
    number: invoice.displayNumber,
    dates: [
      { label: 'Issued', value: invoice.issueDate },
      { label: 'Due', value: invoice.dueDate },
    ],
    party: customerParty(customer, invoice.customerName),
    lines: invoice.lines.map((l) => ({
      description: l.description,
      quantity: l.quantity,
      unitPriceCents: l.unitPriceCents,
      totalCents: l.lineTotalCents,
    })),
    subtotalCents: invoice.subtotalCents,
    taxLines: taxLinesOf(invoice.taxCents),
    totalCents: invoice.totalCents,
    payments: invoice.payments.map((p) => ({
      label: `${dateOnly(p.createdAt, timeZone)} ${p.method === 'custom' ? (p.tenderName ?? 'Payment') : p.method === 'zelle' ? 'Zelle' : p.method}${p.reference ? ` (${p.reference})` : ''}`.trim(),
      cents: p.amountCents,
    })),
    balanceDueCents: invoice.balanceCents,
    notes: invoice.notes,
  };
}

/** Quotes have no number of their own; the first eight characters of the id stand in, as receipts do for orders. */
export const quoteNumber = (id: string): string => `Q-${id.slice(0, 8).toUpperCase()}`;

/** The quote as the adapter returns it: dollars, `items`, `customerName`. */
export interface QuoteDocument {
  id: string;
  customerName?: string | null;
  subtotal: number;
  taxTotal?: number | null;
  total: number;
  notes?: string | null;
  createdAt?: number | string | null;
  expiresAt?: number | string | null;
  items: Array<{ description: string; quantity: number; unitPrice: number; lineTotal: number }>;
}

export function quotePdfData(quote: QuoteDocument, customer: CustomerLike | null, timeZone?: string): PdfDocumentData {
  const dates = [{ label: 'Issued', value: dateOnly(quote.createdAt, timeZone) }];
  // Valid-until stays a UTC date: it is a promise to the customer and a client may store it as a UTC-midnight instant.
  if (quote.expiresAt) dates.push({ label: 'Valid until', value: dateOnly(quote.expiresAt) });
  return {
    kind: 'quote',
    number: quoteNumber(String(quote.id)),
    dates,
    party: customerParty(customer, quote.customerName ?? null),
    lines: quote.items.map((i) => ({
      description: i.description,
      quantity: Number(i.quantity),
      unitPriceCents: toCents(i.unitPrice),
      totalCents: toCents(i.lineTotal),
    })),
    subtotalCents: toCents(quote.subtotal),
    taxLines: taxLinesOf(toCents(quote.taxTotal ?? 0)),
    totalCents: toCents(quote.total),
    notes: quote.notes,
  };
}

/** A purchase order: lines at their ordered cost, no tax; the vendor is the "Supplier". */
export function purchaseOrderPdfData(po: PurchaseOrderDetail, vendor: Vendor | null, timeZone?: string): PdfDocumentData {
  const dates = [{ label: 'Ordered', value: dateOnly(po.createdAt, timeZone) }];
  if (po.expectedAt) dates.push({ label: 'Expected', value: po.expectedAt });
  return {
    kind: 'purchase_order',
    number: po.displayNumber,
    dates,
    party: {
      label: 'Supplier',
      name: po.vendorName,
      lines: [vendor?.email, vendor?.phone].filter((v): v is string => typeof v === 'string' && v.length > 0),
    },
    lines: po.lines.map((l) => ({
      description: `${l.productName ?? 'Product'}${l.sku ? ` (${l.sku})` : ''}`,
      quantity: l.qtyOrdered,
      unitPriceCents: l.unitCostCents,
      totalCents: l.qtyOrdered * l.unitCostCents,
    })),
    subtotalCents: po.totalCents,
    taxLines: [],
    totalCents: po.totalCents,
    notes: po.notes,
  };
}

// ----- rendering -----

const MARGIN = 50;
const PAGE_BOTTOM = 720;
const COL = { desc: MARGIN, qty: 300, unit: 370, total: 450 };

function header(doc: PDFKit.PDFDocument, data: PdfDocumentData, brand: PdfBranding): void {
  if (brand.logo) {
    try {
      doc.image(brand.logo, MARGIN, MARGIN, { fit: [120, 60] });
    } catch (error) {
      logger.warn('The logo could not be embedded in a PDF; rendering without it', error);
    }
  }
  doc.font('Helvetica-Bold').fontSize(14).text(brand.storeName, 200, MARGIN, { width: 362, align: 'right' });
  doc.font('Helvetica').fontSize(9);
  for (const line of brand.addressLines) doc.text(line, 200, doc.y, { width: 362, align: 'right' });

  doc.font('Helvetica-Bold').fontSize(20).text(TITLES[data.kind], MARGIN, 130);
  doc.font('Helvetica').fontSize(10).text(data.number);
  for (const d of data.dates) doc.text(`${d.label}: ${d.value}`);

  doc.moveDown().font('Helvetica-Bold').text(data.party.label);
  doc.font('Helvetica');
  if (data.party.name) doc.text(data.party.name);
  for (const line of data.party.lines) doc.text(line);
  doc.moveDown();
}

function row(doc: PDFKit.PDFDocument, y: number, cells: [string, string, string, string], bold = false): void {
  doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(10);
  doc.text(cells[0], COL.desc, y, { width: COL.qty - COL.desc - 10 });
  doc.text(cells[1], COL.qty, y, { width: 60, align: 'right' });
  doc.text(cells[2], COL.unit, y, { width: 70, align: 'right' });
  doc.text(cells[3], COL.total, y, { width: 112, align: 'right' });
}

function lineTable(doc: PDFKit.PDFDocument, lines: PdfLine[]): void {
  row(doc, doc.y, ['Description', 'Qty', 'Unit', 'Amount'], true);
  doc.moveTo(MARGIN, doc.y + 2).lineTo(562, doc.y + 2).stroke();
  doc.moveDown(0.5);
  for (const l of lines) {
    if (doc.y > PAGE_BOTTOM) doc.addPage();
    const y = doc.y;
    row(doc, y, [l.description, String(l.quantity), formatCents(l.unitPriceCents), formatCents(l.totalCents)]);
    doc.y = Math.max(doc.y, y + 14);
  }
  doc.moveDown();
}

function summary(doc: PDFKit.PDFDocument, data: PdfDocumentData): void {
  const pairs: Array<[string, number, boolean]> = [
    ['Subtotal', data.subtotalCents, false],
    ...data.taxLines.map((t): [string, number, boolean] => [t.label, t.cents, false]),
    ['Total', data.totalCents, true],
    ...(data.payments ?? []).map((p): [string, number, boolean] => [`Paid ${p.label}`, -p.cents, false]),
  ];
  if (data.balanceDueCents !== undefined) pairs.push(['Balance due', data.balanceDueCents, true]);
  for (const [label, cents, bold] of pairs) {
    if (doc.y > PAGE_BOTTOM) doc.addPage();
    const y = doc.y;
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(10);
    doc.text(label, 250, y, { width: 190, align: 'right' });
    doc.text(formatCents(cents), COL.total, y, { width: 112, align: 'right' });
    doc.y = y + 15;
  }
  if (data.notes) doc.moveDown().font('Helvetica').fontSize(9).text(data.notes, MARGIN, doc.y, { width: 512 });
}

/**
 * The PDF as bytes. Compression is off and the creation date is pinned to the document's first date, so
 * the same inputs give the same bytes and a test can assert on content rather than only on the header.
 */
export function renderDocumentPdf(data: PdfDocumentData, brand: PdfBranding): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const created = new Date(`${data.dates[0]?.value || '1970-01-01'}T00:00:00Z`);
    const doc = new PDFDocument({
      size: 'LETTER',
      margin: MARGIN,
      compress: false,
      info: { Title: `${TITLES[data.kind]} ${data.number}`, Author: brand.storeName || 'StewardPOS', CreationDate: created },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    try {
      header(doc, data, brand);
      lineTable(doc, data.lines);
      summary(doc, data);
      doc.end();
    } catch (error) {
      reject(error);
    }
  });
}

/** `Content-Disposition` filename: the document number with anything but letters, digits and dashes removed. */
export const pdfFilename = (number: string): string => `${number.replace(/[^A-Za-z0-9-]/g, '')}.pdf`;

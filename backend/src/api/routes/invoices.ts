import { Router, Response, NextFunction } from 'express';
import { z } from 'zod';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requirePermission } from '../middleware/authorize';
import { NotFoundError, ValidationError } from '../../utils/errors';
import db from '../../services/database';
import * as invoices from '../../services/invoices';
import * as documentSend from '../../services/documentSend';
import { quoteItemSchema } from './quotes';
import type { DocumentLine } from '../../services/documentPricing';

const router = Router();
router.use(authenticate);

/**
 * Invoices (`services` permission: read for lists and detail, write to create, take payment, void).
 *
 * GET  /api/invoices               list, ?status= &customerId= &limit= &offset=
 * GET  /api/invoices/:id           detail: lines, payments, balance due
 * POST /api/invoices               standalone invoice, priced server-side (client prices are ignored)
 * POST /api/invoices/from-quote    accept a quote: convert it, optionally returning a deposit due
 * POST /api/invoices/:id/payments  record a payment (integer cents)
 * POST /api/invoices/:id/void      void an invoice with no payments
 * GET  /api/invoices/:id/pdf       the invoice as a PDF download
 * POST /api/invoices/:id/send      email the PDF to the customer; draft becomes sent only if the email was sent
 *
 * Money in responses is dollars, like quotes. Requests carry cents.
 */

const idSchema = z.string().uuid();
const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Dates are YYYY-MM-DD');

const terms = {
  dueDate: dateOnly.optional(),
  dueDays: z.number().int().min(0).max(365).optional(),
  status: z.enum(['draft', 'sent']).optional(),
  notes: z.string().max(2000).optional(),
};

const createSchema = z.object({
  customerId: z.string().uuid().optional(),
  items: z.array(quoteItemSchema).min(1),
  ...terms,
});

const fromQuoteSchema = z.object({
  quoteId: idSchema,
  depositCents: z.number().int().min(1).optional(),
  ...terms,
});

const paymentSchema = z.object({
  method: z.enum(['cash', 'card', 'zelle', 'store_credit', 'gift_card', 'other', 'custom']),
  amountCents: z.number().int().min(1),
  // Blank is allowed here: whether a reference is needed is the payment type's rule, checked in the service.
  reference: z.string().trim().max(255).optional(),
  tenderTypeId: z.string().uuid().optional(),
});

const listQuerySchema = z.object({
  status: z.enum(['draft', 'sent', 'partly_paid', 'paid', 'void', 'overdue']).optional(),
  customerId: idSchema.optional(),
  number: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0].message);
  return parsed.data;
}

type Item = z.infer<typeof quoteItemSchema>;

const toDocumentLine = (line: Item): DocumentLine =>
  line.serviceId !== undefined
    ? { serviceId: line.serviceId, quantity: line.quantity }
    : {
        productId: line.productId as string,
        variantId: line.variantId,
        modifierOptionIds: line.modifierOptionIds,
        notes: line.notes,
        quantity: line.quantity,
      };

router.get('/', requirePermission('services', 'read'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { limit, offset, ...filter } = parse(listQuerySchema, req.query);
    const { invoices: rows, total } = await db.getAdapter().listInvoices(filter, limit, offset);
    res.json({
      success: true,
      data: rows.map(invoices.invoiceToWire),
      meta: { total, limit, offset, hasMore: offset + rows.length < total },
    });
  } catch (error) {
    next(error);
  }
});

router.get('/:id', requirePermission('services', 'read'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const invoice = await db.getAdapter().getInvoice(parse(idSchema, req.params.id));
    if (!invoice) throw new NotFoundError('Invoice');
    res.json({ success: true, data: invoices.invoiceDetailToWire(invoice) });
  } catch (error) {
    next(error);
  }
});

router.get('/:id/pdf', requirePermission('services', 'read'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const pdf = await documentSend.invoicePdf(parse(idSchema, req.params.id));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${pdf.filename}"`);
    res.send(pdf.buffer);
  } catch (error) {
    next(error);
  }
});

router.post('/', requirePermission('services', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const body = parse(createSchema, req.body);
    const invoice = await invoices.createStandalone(req, {
      customerId: body.customerId,
      lines: body.items.map(toDocumentLine),
      descriptions: body.items.map((item) => item.description),
      dueDate: body.dueDate,
      dueDays: body.dueDays,
      status: body.status,
      notes: body.notes,
    });
    res.status(201).json({ success: true, data: invoices.invoiceDetailToWire(invoice) });
  } catch (error) {
    next(error);
  }
});

router.post('/from-quote', requirePermission('services', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { quoteId, ...options } = parse(fromQuoteSchema, req.body);
    const { invoice, depositDueCents } = await invoices.createFromQuote(req, quoteId, options);
    res.status(201).json({
      success: true,
      data: {
        invoice: invoices.invoiceDetailToWire(invoice),
        // A request to collect, not a payment: nothing is recorded until POST /:id/payments.
        depositDue: depositDueCents / 100,
      },
    });
  } catch (error) {
    next(error);
  }
});

router.post('/:id/payments', requirePermission('services', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const id = parse(idSchema, req.params.id);
    const result = await invoices.recordPayment(req, id, parse(paymentSchema, req.body));
    res.status(201).json({
      success: true,
      data: { invoice: invoices.invoiceToWire(result.invoice), payment: invoices.paymentToWire(result.payment) },
    });
  } catch (error) {
    next(error);
  }
});

router.post('/:id/void', requirePermission('services', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const invoice = await invoices.voidInvoice(req, parse(idSchema, req.params.id));
    res.json({ success: true, data: invoices.invoiceToWire(invoice) });
  } catch (error) {
    next(error);
  }
});

router.post('/:id/send', requirePermission('services', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const result = await documentSend.sendInvoice(req, parse(idSchema, req.params.id));
    res.json({ success: true, data: documentSend.invoiceSendToWire(result) });
  } catch (error) {
    next(error);
  }
});

export default router;

import { parseInstantParam } from '../../services/reports';
import { Router, Response, NextFunction } from 'express';
import { z } from 'zod';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requirePermission } from '../middleware/authorize';
import { ValidationError, NotFoundError, ServiceUnavailableError } from '../../utils/errors';
import { sendEmail } from '../../services/email';
import { renderTemplate } from '../../services/templates';
import { renderReceiptHtml, formatReceiptDate } from '../../services/receiptHtml';
import db from '../../services/database';
import logger from '../../utils/logger';
import { requireCampaign } from '../../services/campaigns';
import { sendSms } from '../../services/sms';
import { phoneSchema } from '../../utils/phone';
import { buildReceiptSms, hasLargeDonation, DONATION_EMAIL_ONLY_MESSAGE } from '../../services/receiptSms';

const router = Router();

// All receipt routes require authentication
router.use(authenticate);

/**
 * Receipts API Routes
 * 
 * GET    /api/receipts              - List all receipts (orders)
 * GET    /api/receipts/:id          - Get receipt by order ID
 * GET    /api/receipts/search       - Search receipts
 * POST   /api/receipts/:id/resend   - Resend receipt email
 * POST   /api/receipts/:id/text     - Text a short receipt
 * GET    /api/receipts/:id/history  - Get resend history
 */

// Validation schemas
/**
 * The plain-text receipt a customer receives (the text part; the designed HTML
 * part is `renderReceiptHtml`, which follows the same content rules). The date
 * is in the store's time zone, not the server's.
 */
export function renderReceiptText(
  order: Record<string, unknown>,
  subject: string,
  includeItems: boolean,
  donationNote: string | null = null,
  timeZone?: string
): string {
  const money = (value: unknown) => `$${Number(value ?? 0).toFixed(2)}`;
  const lines = [subject, formatReceiptDate(Number(order.createdAt), timeZone), ''];
  const allItems = (order.items as Array<Record<string, unknown>>) ?? [];
  // A donation sits on its own line below the items and above tax, not among them.
  const donation = allItems.find((item) => item.kind === 'donation');

  if (includeItems) {
    for (const item of allItems.filter((line) => line.kind !== 'donation')) {
      // `nameSnapshot` and `lineTotal` are the real field names - guessing at
      // `productName`/`total` rendered every line as "1 x Item  $0.00".
      //
      // The snapshot is also the correct field on principle: it is the name as
      // sold, so renaming a product later cannot rewrite a receipt already
      // issued for it.
      const variant = [item.size, item.color].filter(Boolean).join(' ');
      const name = `${item.nameSnapshot ?? 'Item'}${variant ? ` (${variant})` : ''}`;
      lines.push(`${item.quantity} x ${name}  ${money(item.lineTotal)}`);
    }
    lines.push('');
  }

  lines.push(`Subtotal  ${money(Number(order.subtotal ?? 0) - Number(donation?.lineTotal ?? 0))}`);
  // Only when there was one - a "Discount $0.00" line invites the question of
  // which discount, and there wasn't one.
  if (Number(order.discountTotal ?? 0) > 0) lines.push(`Discount  -${money(order.discountTotal)}`);
  if (donation) lines.push(`${String(donation.nameSnapshot)}  ${money(donation.lineTotal)}`);
  lines.push(`Tax       ${money(order.taxTotal)}`);
  lines.push(`Total     ${money(order.total)}`);
  if (order.paymentMethod) lines.push(`Paid by   ${order.paymentMethod}`);
  // A confirmation or check number the cashier recorded against a shop-defined payment type.
  for (const payment of (order.payments as Array<Record<string, unknown>> | undefined) ?? []) {
    if (payment.method === 'custom' && payment.reference) lines.push(`${payment.tenderName ?? 'Payment'}: ${payment.reference}`);
  }
  if (donation && donationNote) lines.push('', donationNote);

  /**
   * The card-network fields, on an emailed receipt as much as a printed one.
   *
   * The obligation to show the application name and the AID for a chip payment
   * is about the receipt the customer receives, not about paper — so a receipt
   * arriving by email without them falls short of the same requirement.
   *
   * Each line only when the processor reported it: a contactless tap does not
   * negotiate the same set as an inserted chip, and "AID" with nothing after it
   * reads as a fault rather than as an absence.
   */
  const receipt = order.cardReceipt as Record<string, unknown> | null | undefined;
  if (receipt) {
    const emv: Array<[string, unknown]> = [
      ['App', receipt.applicationPreferredName],
      ['AID', receipt.dedicatedFileName],
      ['Account', receipt.accountType],
      ['Auth', receipt.authorizationCode],
      ['ARC', receipt.authorizationResponseCode],
      ['AC', receipt.applicationCryptogram],
      ['TVR', receipt.terminalVerificationResults],
      ['TSI', receipt.transactionStatusInformation],
      ['CVM', receipt.cardholderVerificationMethod],
    ];
    const present = emv.filter(
      ([, value]) => value !== null && value !== undefined && value !== ''
    );
    if (present.length > 0) {
      lines.push('');
      for (const [label, value] of present) lines.push(`${label}  ${String(value)}`);
    }
  }

  return lines.join('\n');
}

/** The admin's receipt note for donations, or null; the app adds no wording of its own. */
async function donationNoteOf(adapter: ReturnType<typeof db.getAdapter>, order: Record<string, unknown>): Promise<string | null> {
  const hasDonation = ((order.items as Array<Record<string, unknown>>) ?? []).some((item) => item.kind === 'donation');
  if (!hasDonation) return null;
  const note = ((await adapter.getSettings()) as { config?: { donationReceiptNote?: string | null } } | null)?.config?.donationReceiptNote;
  return note ? note : null;
}

const resendReceiptSchema = z.object({
  email: z.string().email(),
  includeItems: z.boolean().default(true),
});

const searchReceiptsSchema = z.object({
  query: z.string().optional(),
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  customerEmail: z.string().optional(),
  minAmount: z.string().optional(),
  maxAmount: z.string().optional(),
  paymentMethod: z.string().optional(),
  /** 'instore', or the external source an order came from (a web shop, a delivery app). */
  source: z.string().trim().min(1).max(40).optional(),
  /** Only sales tagged with this campaign (T-70). */
  campaignId: z.string().max(64).optional(),
  limit: z.string().optional(),
  offset: z.string().optional(),
});

/**
 * GET /api/receipts
 * List all receipts (orders) with pagination
 */
router.get('/', requirePermission('orders', 'read'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const adapter = db.getAdapter();
    const limit = req.query.limit ? parseInt(req.query.limit as string) : 50;
    const offset = req.query.offset ? parseInt(req.query.offset as string) : 0;

    const orders = await adapter.getAllOrders();
    
    // Apply pagination
    const paginatedOrders = orders.slice(offset, offset + limit);

    // Returns for the whole page in one query, then grouped in memory.
    //
    // This mapped over the page calling `getReturnsByOrder` per order, and each
    // of those ran a second query for line items — around a hundred round trips
    // to render fifty receipts, for two fields.
    const returnsForPage = await adapter.getReturnSummariesByOrderIds(
      paginatedOrders.map((order) => order.id)
    );

    const returnsByOrder = new Map<string, typeof returnsForPage>();
    for (const ret of returnsForPage) {
      const key = ret.originalOrderId as string;
      const bucket = returnsByOrder.get(key) ?? [];
      bucket.push(ret);
      returnsByOrder.set(key, bucket);
    }

    const receiptsWithReturns = paginatedOrders.map((order) => {
      const returns = returnsByOrder.get(order.id) ?? [];

      // Only a completed return has paid anything out. This counted every
      // return regardless of status, so an order with a pending return reported
      // a lower net here than the single-receipt endpoint reported for the same
      // sale — two screens disagreeing about the day's takings.
      const totalReturned = returns.reduce(
        (sum, r) => (r.status === 'completed' ? sum + (r.total as number) : sum),
        0
      );

      return {
        ...order,
        hasReturns: returns.length > 0,
        returnCount: returns.length,
        totalReturned,
        netTotal: (order.total as number) - totalReturned,
      };
    });

    res.json({
      success: true,
      data: receiptsWithReturns,
      pagination: {
        total: orders.length,
        limit,
        offset,
        hasMore: offset + limit < orders.length,
      },
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/receipts/search
 * Search receipts with filters
 */
router.get('/search', requirePermission('orders', 'read'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const params = searchReceiptsSchema.parse(req.query);
    const adapter = db.getAdapter();
    const campaign = params.campaignId ? await requireCampaign(params.campaignId) : undefined;

    const orders = await adapter.searchOrders({
      query: params.query,
      startDate: await parseInstantParam(params.startDate, 'startDate', false),
      endDate: await parseInstantParam(params.endDate, 'endDate', true),
      customerEmail: params.customerEmail,
      minAmount: params.minAmount ? parseFloat(params.minAmount) : undefined,
      maxAmount: params.maxAmount ? parseFloat(params.maxAmount) : undefined,
      paymentMethod: params.paymentMethod,
      source: params.source?.toLowerCase(),
      campaignId: campaign?.id,
      limit: params.limit ? parseInt(params.limit) : 50,
      offset: params.offset ? parseInt(params.offset) : 0,
    });

    res.json({
      success: true,
      data: orders,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ValidationError(error.issues[0].message));
    } else {
      next(error);
    }
  }
});

/**
 * GET /api/receipts/:id
 * Get full receipt details by order ID
 */
router.get('/:id', requirePermission('orders', 'read'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const adapter = db.getAdapter();

    const order = await adapter.getOrderById(id);
    if (!order) {
      throw new NotFoundError('Receipt not found');
    }

    // Get any returns for this order
    const returns = await adapter.getReturnsByOrder(id);

    // Get receipt email history
    const emailHistory = await adapter.getReceiptEmailHistory(id);

    res.json({
      success: true,
      data: {
        ...order,
        returns,
        emailHistory,
        canReturn: returns.length === 0 || returns.every(r => r.status === 'rejected'),
        netTotal: order.total - returns.reduce((sum, r) => r.status === 'completed' ? sum + r.total : sum, 0),
      },
    });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/receipts/:id/resend
 * Resend receipt to email
 */
router.post('/:id/resend', requirePermission('orders', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const data = resendReceiptSchema.parse(req.body);
    const adapter = db.getAdapter();

    // Get the order
    const order = await adapter.getOrderById(id);
    if (!order) {
      throw new NotFoundError('Receipt not found');
    }

    const receiptContent = {
      orderId: order.id,
      createdAt: order.createdAt,
      items: order.items,
      subtotal: order.subtotal,
      discountTotal: order.discountTotal,
      taxTotal: order.taxTotal,
      total: order.total,
      paymentMethod: order.paymentMethod,
      customerEmail: order.customerEmail,
    };

    const orderRef = id.slice(0, 8).toUpperCase();
    const settings = (await adapter.getSettings()) as Record<string, unknown> | null;
    const timeZone = typeof settings?.timezone === 'string' ? settings.timezone : undefined;
    const donationNote = await donationNoteOf(adapter, order);
    const receiptText = renderReceiptText(order, `Receipt #${orderRef}`, data.includeItems, donationNote, timeZone);
    const htmlOptions = { includeItems: data.includeItems, donationNote };
    const rendered = await renderTemplate('receipt', 'email', {
      orderId: orderRef,
      receipt: receiptText,
      receiptHtml: renderReceiptHtml(order, settings, htmlOptions),
    });
    // A shop's own template keeps its wording, inside the same header and footer.
    if (rendered.enabled && !rendered.designed) {
      rendered.html = renderReceiptHtml(order, settings, { ...htmlOptions, customBodyHtml: rendered.html });
    }

    // A switched-off template sends nothing, and the log says so.
    if (!rendered.enabled) {
      await adapter.createMessageLog({
        channel: 'email',
        template: 'receipt',
        recipient: data.email,
        status: 'suppressed',
        error: 'The receipt template is switched off',
      });
      res.json({
        success: true,
        message: 'The receipt template is switched off, so nothing was sent',
        data: { sentTo: data.email, status: 'suppressed', detail: 'Template disabled', receiptContent },
      });
      return;
    }

    const subject = rendered.subject;

    // This used to log `status: 'sent'` and reply "Receipt sent to ..." without
    // anything being sent. A shop reading its own resend history would see a
    // customer had been emailed when they had not - the worst kind of wrong,
    // because it looks like evidence.
    const result = await sendEmail({
      to: data.email,
      subject,
      template: 'receipt',
      text: rendered.text,
      html: rendered.html,
    });

    // Recorded whatever the outcome, including failures: a resend that did not
    // arrive is exactly what someone reads this history to find out.
    await adapter.logReceiptEmail({
      orderId: id,
      recipientEmail: data.email,
      subject,
      receiptType: 'sale',
      // The actual outcome, including `logged`. Recording a log-only send as
      // `failed` is its own lie: it shows a bounce to someone reading the
      // history to find out whether their customer got the receipt.
      status: result.status,
      sentBy: req.user?.id,
    });

    if (result.status === 'failed') {
      logger.warn(`Receipt for order ${id} could not be emailed to ${data.email}: ${result.detail}`);
      throw new ServiceUnavailableError(`The receipt could not be sent: ${result.detail}`);
    }

    logger.info(`Receipt for order ${id} to ${data.email}: ${result.status}`);

    res.json({
      success: true,
      // The message reflects what actually happened. With no mail adapter
      // configured the default is `console`, and claiming delivery there is the
      // bug this replaces.
      message:
        result.status === 'sent'
          ? `Receipt sent to ${data.email}`
          : `No email adapter is configured, so the receipt for ${data.email} was written to the server log instead`,
      data: {
        sentTo: data.email,
        status: result.status,
        detail: result.detail,
        receiptContent,
      },
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ValidationError(error.issues[0].message));
    } else {
      next(error);
    }
  }
});

const textReceiptSchema = z.object({ phone: phoneSchema });

/**
 * POST /api/receipts/:id/text
 * Text a short receipt to a phone typed at the register. The number is one-time: no consent row and
 * no customer record are written. Same permission and rate limit as /resend.
 */
router.post('/:id/text', requirePermission('orders', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { phone } = textReceiptSchema.parse(req.body);
    const adapter = db.getAdapter();
    const order = await adapter.getOrderById(req.params.id);
    if (!order) throw new NotFoundError('Receipt not found');
    if (hasLargeDonation(order)) throw new ValidationError(DONATION_EMAIL_ONLY_MESSAGE);

    const settings = (await adapter.getSettings()) as Record<string, unknown> | null;
    const timeZone = typeof settings?.timezone === 'string' ? settings.timezone : undefined;
    const body = await buildReceiptSms(order, settings, timeZone);
    const { status, detail } = await sendSms(phone, body, 'receipt');
    res.json({ success: true, data: { status, detail } });
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ValidationError(error.issues[0].message));
    } else {
      next(error);
    }
  }
});

/**
 * GET /api/receipts/:id/history
 * Get receipt email send history
 */
router.get('/:id/history', requirePermission('orders', 'read'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const adapter = db.getAdapter();

    const history = await adapter.getReceiptEmailHistory(id);

    res.json({
      success: true,
      data: history,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/receipts/:id/start-return
 * Helper endpoint to start a return from a receipt
 */
router.post('/:id/start-return', requirePermission('orders', 'read'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const adapter = db.getAdapter();

    // Get the order with items
    const order = await adapter.getOrderById(id);
    if (!order) {
      throw new NotFoundError('Receipt not found');
    }

    // Check if order has already been fully returned
    const existingReturns = await adapter.getReturnsByOrder(id);
    const completedReturns = existingReturns.filter(r => r.status === 'completed');
    
    // Calculate what's already been returned
    const returnedItems: Record<string, number> = {};
    for (const ret of completedReturns) {
      if (ret.items) {
        for (const item of ret.items) {
          const key = item.originalOrderItemId || item.productId;
          returnedItems[key] = (returnedItems[key] || 0) + item.returnQuantity;
        }
      }
    }

    // Build returnable items
    const returnableItems = (order.items || []).map((item: Record<string, unknown>) => {
      const key = String(item.id || item.productId);
      const alreadyReturned = returnedItems[key] || 0;
      const returnableQty = Number(item.quantity ?? 0) - alreadyReturned;
      
      return {
        originalOrderItemId: item.id,
        productId: item.productId,
        variantId: item.variantId,
        nameSnapshot: item.nameSnapshot,
        size: item.size,
        color: item.color,
        originalQuantity: item.quantity,
        alreadyReturned,
        returnableQuantity: Math.max(0, returnableQty),
        unitPrice: item.unitPrice,
        canReturn: returnableQty > 0,
      };
    });

    res.json({
      success: true,
      data: {
        order: {
          id: order.id,
          createdAt: order.createdAt,
          total: order.total,
          customerEmail: order.customerEmail,
          customerPhone: order.customerPhone,
          paymentMethod: order.paymentMethod,
        },
        returnableItems,
        hasReturnableItems: returnableItems.some((i: Record<string, unknown>) => (i.canReturn as boolean) === true),
        existingReturns: existingReturns.length,
      },
    });
  } catch (error) {
    next(error);
  }
});

export default router;


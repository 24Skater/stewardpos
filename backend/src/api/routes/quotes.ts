import { Router, Response, NextFunction } from 'express';
import { z } from 'zod';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requirePermission } from '../middleware/authorize';
import { ValidationError, NotFoundError } from '../../utils/errors';
import { partialUpdate } from '../../utils/zod';
import db from '../../services/database';
import { priceDocument } from '../../services/documentPricing';
import { NOTES_MAX, modifierOptionIds } from '../../services/cartPricing';
import * as documentSend from '../../services/documentSend';
import logger from '../../utils/logger';

const router = Router();

// All quote routes require authentication
router.use(authenticate);

/**
 * Quote (Service Order) API Routes
 * 
 * GET    /api/quotes              - List all quotes
 * GET    /api/quotes/:id          - Get quote by ID
 * GET    /api/quotes/customer/:id - Get quotes by customer
 * POST   /api/quotes              - Create new quote
 * PUT    /api/quotes/:id          - Update quote
 * PUT    /api/quotes/:id/status   - Update quote status
 * DELETE /api/quotes/:id          - Delete quote
 * GET    /api/quotes/:id/pdf      - The quote as a PDF download
 * POST   /api/quotes/:id/send     - Email the PDF; draft becomes sent only if the email was sent
 */

// Validation schemas
//
// A line names what is sold and how many; every price, tax and total is computed here by
// `priceDocument`. Client-sent `unitPrice`, `lineTotal`, `subtotal`, `taxTotal` and `total` are not
// in the schemas, so Zod drops them. Open prices and gift cards are register-only and are refused.
const registerOnly = (what: string) => z.undefined({ error: `${what} cannot be used on a quote` }).optional();

export const quoteItemSchema = z
  .object({
    productId: z.string().min(1).optional(),
    variantId: z.string().min(1).optional(),
    modifierOptionIds: modifierOptionIds.optional(),
    notes: z.string().max(NOTES_MAX).optional(),
    serviceId: z.string().min(1).optional(),
    // Display text only (the UI folds collected details into it); defaults to the catalog name.
    description: z.string().min(1).max(255).optional(),
    quantity: z.number().min(0.01),
    openPriceCents: registerOnly('An open price'),
  })
  .refine((line) => (line.productId === undefined) !== (line.serviceId === undefined), {
    message: 'A line needs either a productId or a serviceId',
  })
  .refine((line) => line.serviceId === undefined || (!line.variantId && !line.modifierOptionIds && !line.notes), {
    message: 'A service line cannot have a variant, modifiers or notes',
  });

const createQuoteSchema = z.object({
  customerId: z.string().optional(),
  items: z.array(quoteItemSchema).min(1),
  notes: z.string().optional(),
  status: z.enum(['draft', 'sent', 'accepted', 'rejected', 'completed', 'cancelled']).default('draft'),
  expiresAt: z.number().optional(),
  giftCards: registerOnly('A gift card'),
});

type QuoteItemInput = z.infer<typeof quoteItemSchema>;

/** Lines in, server-priced lines and totals out; the only source of money on a stored quote. */
export async function priceItems(items: QuoteItemInput[]) {
  const priced = await priceDocument(
    items.map((line) =>
      line.serviceId !== undefined
        ? { serviceId: line.serviceId, quantity: line.quantity }
        : {
            productId: line.productId as string,
            variantId: line.variantId,
            modifierOptionIds: line.modifierOptionIds,
            notes: line.notes,
            quantity: line.quantity,
          }
    )
  );
  const lines = priced.lines.map((line, i) => ({ ...line, description: items[i].description ?? line.description }));
  return { items: lines, subtotal: priced.subtotal, taxTotal: priced.taxTotal, total: priced.total };
}

const updateQuoteSchema = partialUpdate(createQuoteSchema);

const updateStatusSchema = z.object({
  status: z.enum(['draft', 'sent', 'accepted', 'rejected', 'completed', 'cancelled']),
});

/**
 * GET /api/quotes
 * List all quotes
 */
router.get('/', requirePermission('services', 'read'), async (_req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const adapter = db.getAdapter();
    const quotes = await adapter.getAllQuotes();

    logger.info(`Retrieved ${quotes.length} quotes`);

    res.json({
      success: true,
      data: quotes,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/quotes/customer/:customerId
 * Get quotes by customer ID
 */
router.get('/customer/:customerId', requirePermission('services', 'read'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { customerId } = req.params;
    const adapter = db.getAdapter();
    const quotes = await adapter.getQuotesByCustomer(customerId);

    res.json({
      success: true,
      data: quotes,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/quotes/:id
 * Get quote by ID
 */
router.get('/:id', requirePermission('services', 'read'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const adapter = db.getAdapter();
    const quote = await adapter.getQuoteById(id);

    if (!quote) {
      throw new NotFoundError('Quote not found');
    }

    res.json({
      success: true,
      data: quote,
    });
  } catch (error) {
    next(error);
  }
});

router.get('/:id/pdf', requirePermission('services', 'read'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const pdf = await documentSend.quotePdf(req.params.id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${pdf.filename}"`);
    res.send(pdf.buffer);
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/quotes
 * Create new quote (service order)
 */
router.post('/', requirePermission('services', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const quoteData = createQuoteSchema.parse(req.body);
    const adapter = db.getAdapter();
    const quote = await adapter.createQuote({ ...quoteData, ...(await priceItems(quoteData.items)) });

    logger.info(`Created quote: ${quote.id}`);

    res.status(201).json({
      success: true,
      data: quote,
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
 * PUT /api/quotes/:id
 * Update quote
 */
router.put('/:id', requirePermission('services', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const quoteData = updateQuoteSchema.parse(req.body);
    const adapter = db.getAdapter();
    // Totals are replaced only when the lines are; otherwise the stored, frozen figures stand.
    const priced = quoteData.items ? await priceItems(quoteData.items) : {};
    const quote = await adapter.updateQuote(id, { ...quoteData, ...priced });

    if (!quote) {
      throw new NotFoundError('Quote not found');
    }

    logger.info(`Updated quote: ${id}`);

    res.json({
      success: true,
      data: quote,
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
 * PUT /api/quotes/:id/status
 * Update quote status
 */
router.put('/:id/status', requirePermission('services', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const { status } = updateStatusSchema.parse(req.body);
    const adapter = db.getAdapter();
    const quote = await adapter.updateQuoteStatus(id, status);

    if (!quote) {
      throw new NotFoundError('Quote not found');
    }

    logger.info(`Updated quote ${id} status to: ${status}`);

    res.json({
      success: true,
      data: quote,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ValidationError(error.issues[0].message));
    } else {
      next(error);
    }
  }
});

router.post('/:id/send', requirePermission('services', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { quote, emailStatus, emailDetail } = await documentSend.sendQuote(req, req.params.id);
    res.json({ success: true, data: { ...quote, emailStatus, emailDetail } });
  } catch (error) {
    next(error);
  }
});

/**
 * DELETE /api/quotes/:id
 * Delete quote
 */
router.delete('/:id', requirePermission('services', 'delete'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const adapter = db.getAdapter();
    const deleted = await adapter.deleteQuote(id);

    if (!deleted) {
      throw new NotFoundError('Quote not found');
    }

    logger.info(`Deleted quote: ${id}`);

    res.json({
      success: true,
      message: 'Quote deleted successfully',
    });
  } catch (error) {
    next(error);
  }
});

export default router;


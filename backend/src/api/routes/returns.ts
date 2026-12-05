import { parseInstantParam } from '../../services/reports';
import { Router, Response, NextFunction } from 'express';
import { z } from 'zod';
import crypto from 'crypto';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requirePermission } from '../middleware/authorize';
import { resolveCallerRegister, readOverrideToken } from '../middleware/registerContext';
import { SHIFT_REQUIRED, OVERRIDE_REQUIRED } from '../middleware/registerErrorCodes';
import { ValidationError, NotFoundError, UnprocessableEntityError, ConflictError } from '../../utils/errors';
import db from '../../services/database';
import logger from '../../utils/logger';
import { audit } from '../../services/audit';
import { getOpenShift, touchShift } from '../../services/registerShifts';
import { consumeOverride, describeOverrideFailure } from '../../services/registerOverrides';
import {
  repriceReturn,
  type OriginalOrder,
  type PriorReturn,
} from '../../services/returnPricing';
import { resolveTerminal } from '../../services/terminalGateway';
import { RefundNotSupportedError } from '../../terminal/errors';
import type { RefundResult } from '../../terminal/TerminalPort';
import { toCents } from '../../services/pricing';
import { refundToCards } from '../../services/giftCards';
import { reverseLoyaltyForRefund } from '../../loyalty';
import { creditRefundCents } from '../../adapters/db/memberships';

const router = Router();

// All return routes require authentication
router.use(authenticate);

/**
 * Returns & Refunds API Routes
 * 
 * GET    /api/returns              - List all returns
 * GET    /api/returns/:id          - Get return by ID
 * GET    /api/returns/order/:id    - Get returns for an order
 * GET    /api/returns/customer/:id - Get returns for a customer
 * POST   /api/returns              - Create a return
 * PUT    /api/returns/:id          - Update return
 * PUT    /api/returns/:id/status   - Update return status
 * POST   /api/returns/:id/process-refund - Process refund
 * POST   /api/returns/:id/restock  - Restock items
 */

// Helper to preprocess null/empty values to undefined
const nullToUndefined = (val: unknown) => (val === null || val === undefined || val === '' ? undefined : val);

// Validation schemas
const returnItemSchema = z.object({
  originalOrderItemId: z.preprocess(nullToUndefined, z.string().optional()),
  productId: z.string(),
  variantId: z.preprocess(nullToUndefined, z.string().optional()),
  nameSnapshot: z.string(),
  size: z.preprocess(nullToUndefined, z.string().optional()),
  color: z.preprocess(nullToUndefined, z.string().optional()),
  originalQuantity: z.number().int().min(1),
  returnQuantity: z.number().int().min(1),
  unitPrice: z.number().min(0),
  lineTotal: z.number().min(0),
  condition: z.enum(['good', 'damaged', 'defective', 'opened']).default('good'),
  notes: z.preprocess(nullToUndefined, z.string().optional()),
});

const createReturnSchema = z.object({
  originalOrderId: z.string(),
  /**
   * `exchange` is refused, deliberately.
   *
   * It was accepted and then priced as a plain return: the customer got a full
   * refund and nothing was charged for the replacement, so they left with a new
   * item and their money back. Verified against the live stack before this.
   *
   * Nothing anywhere carries replacement items — not this schema, not the DTOs,
   * not the admin UI — so there is no exchange to price, only a refund wearing
   * the wrong label. Refusing it costs nobody anything today and closes the
   * hole. Implementing it means replacement line items, a price difference that
   * can go either way, and stock moving in both directions; that is a feature,
   * and building it blind against no interface would be guesswork.
   */
  returnType: z
    .enum(['return', 'exchange', 'void'], {
      error: 'returnType must be "return" or "void"',
    })
    .default('return')
    .refine((value) => value !== 'exchange', {
      message:
        'Exchanges are not supported yet. Record a return, then ring up the replacement as a new sale.',
    }),
  customerEmail: z.preprocess(nullToUndefined, z.string().email().optional()),
  customerPhone: z.preprocess(nullToUndefined, z.string().optional()),
  customerId: z.preprocess(nullToUndefined, z.string().optional()),
  items: z.array(returnItemSchema).min(1),
  subtotal: z.number().min(0),
  taxTotal: z.number().min(0).default(0),
  total: z.number().min(0),
  refundMethod: z.preprocess(nullToUndefined, z.enum(['original_payment', 'store_credit', 'gift_card', 'cash', 'card']).optional()),
  reasonCode: z.preprocess(nullToUndefined, z.enum(['defective', 'wrong_item', 'not_needed', 'damaged', 'other']).optional()),
  reasonDetails: z.preprocess(nullToUndefined, z.string().optional()),
  internalNotes: z.preprocess(nullToUndefined, z.string().optional()),
  restockItems: z.boolean().default(true),
  restockingFee: z.number().min(0).default(0),
});

const updateReturnStatusSchema = z.object({
  status: z.enum(['pending', 'approved', 'completed', 'rejected']),
  internalNotes: z.string().optional(),
});

const processRefundSchema = z.object({
  refundMethod: z.enum(['original_payment', 'store_credit', 'gift_card', 'cash', 'card']),
  amount: z.number().min(0).optional(), // Partial refund amount
  notes: z.string().optional(),
});

// Generate unique return number
function generateReturnNumber(): string {
  const date = new Date();
  const prefix = 'RET';
  const datePart = date.toISOString().slice(0, 10).replace(/-/g, '');
  const randomPart = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `${prefix}-${datePart}-${randomPart}`;
}

// Generate store credit code
function generateStoreCreditCode(): string {
  return 'SC-' + crypto.randomBytes(6).toString('hex').toUpperCase();
}

/**
 * GET /api/returns
 * List all returns with optional filters
 */
router.get('/', requirePermission('returns', 'read'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const adapter = db.getAdapter();
    const { status, startDate, endDate, customerId } = req.query;
    
    const returns = await adapter.getAllReturns({
      status: status as string,
      startDate: await parseInstantParam(startDate as string | undefined, 'startDate', false),
      endDate: await parseInstantParam(endDate as string | undefined, 'endDate', true),
      customerId: customerId as string,
    });

    res.json({
      success: true,
      data: returns,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/returns/stats
 * Get return statistics for reporting
 */
router.get('/stats', requirePermission('returns', 'read'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const adapter = db.getAdapter();
    const { startDate, endDate } = req.query;
    
    const stats = await adapter.getReturnStats({
      startDate: await parseInstantParam(startDate as string | undefined, 'startDate', false),
      endDate: await parseInstantParam(endDate as string | undefined, 'endDate', true),
    });

    res.json({
      success: true,
      data: stats,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/returns/order/:orderId
 * Get returns for a specific order
 */
router.get('/order/:orderId', requirePermission('returns', 'read'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { orderId } = req.params;
    const adapter = db.getAdapter();
    const returns = await adapter.getReturnsByOrder(orderId);

    res.json({
      success: true,
      data: returns,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/returns/customer/:customerId
 * Get returns for a specific customer
 */
router.get('/customer/:customerId', requirePermission('returns', 'read'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { customerId } = req.params;
    const adapter = db.getAdapter();
    const returns = await adapter.getReturnsByCustomer(customerId);

    res.json({
      success: true,
      data: returns,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/returns/:id
 * Get return by ID with items
 */
router.get('/:id', requirePermission('returns', 'read'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const adapter = db.getAdapter();
    const returnData = await adapter.getReturnById(id);

    if (!returnData) {
      throw new NotFoundError('Return not found');
    }

    res.json({
      success: true,
      data: returnData,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/returns
 * Create a new return
 */
router.post('/', requirePermission('returns', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const data = createReturnSchema.parse(req.body);
    const adapter = db.getAdapter();

    const register = await resolveCallerRegister(req);
    if (!register.canRefund) {
      throw new UnprocessableEntityError(
        `Register ${register.displayCode} cannot process refunds`
      );
    }

    // Same rule as checkout: a shift, when one is open, is who is actually
    // standing at this till; a register that requires sign-in refuses
    // outright rather than fall back to whoever's session this is.
    const openShift = await getOpenShift(adapter, register.id);
    if (!openShift && register.requireSignIn) {
      throw new ConflictError(
        `Register ${register.displayCode} requires a cashier to sign in with a PIN before processing a return`,
        SHIFT_REQUIRED
      );
    }

    const originalOrder = await adapter.getOrderById(data.originalOrderId);
    if (!originalOrder) {
      throw new NotFoundError('Original order not found');
    }

    // Reprice against the order. Line prices, quantities, and totals all come
    // from what was actually sold and not already returned - the request only
    // says which lines and how many. Storing the client's figures let a return
    // against a $1 order claim $9,999 and be paid out in full.
    const priorReturns = await adapter.getReturnsByOrder(data.originalOrderId);
    const priced = repriceReturn(
      originalOrder as unknown as OriginalOrder,
      data.items.map((item) => ({
        originalOrderItemId: item.originalOrderItemId,
        productId: item.productId,
        returnQuantity: item.returnQuantity,
        condition: item.condition,
        notes: item.notes,
      })),
      priorReturns as unknown as PriorReturn[],
      { restockingFee: data.restockingFee }
    );

    // Generate return number
    const returnNumber = generateReturnNumber();

    // Set when a supervisor authorises a void, so the return row itself names
    // the approver. Stays null on an ordinary refund, which needs nobody.
    let overrideByUserId: string | null = null;

    // A void needs a manager override, unconditionally — unlike a discount
    // or a drawer variance, there is no threshold under which a void is fine
    // on its own. Consumed here, with `returnNumber` (generated above, not
    // the DB-assigned id which doesn't exist yet) as the entity id, so the
    // override row records which return this was even though the return
    // itself hasn't been created yet.
    if (data.returnType === 'void') {
      const overrideToken = readOverrideToken(req);
      if (!overrideToken) {
        throw new ConflictError('Voiding this sale needs a supervisor override', OVERRIDE_REQUIRED, {
          action: 'void',
        });
      }

      const consumed = await consumeOverride(adapter, {
        token: overrideToken,
        action: 'void',
        registerId: register.id,
        entity: 'return',
        entityId: returnNumber,
        afterValue: priced.total,
      });
      if (typeof consumed === 'string') {
        throw new ConflictError(describeOverrideFailure(consumed), OVERRIDE_REQUIRED, { action: 'void' });
      }

      // Stamp the approver on the return itself, not only on the override row.
      // `orders.override_by_user_id` is filled the same way for an approved
      // discount, and a reader asking "which refunds did a manager authorise"
      // should not have to know that one of the two tables answers by join and
      // the other by column.
      overrideByUserId = String(consumed.override.approverUserId);
    }

    // Create the return
    const returnData = await adapter.createReturn({
      ...data,
      ...priced,
      returnNumber,
      status: 'pending',
      refundStatus: 'pending',
      createdBy: req.user?.id,
      registerId: register.id,
      // The signed-in cashier's shift, when one is open, is who actually
      // processed this return - see orders.ts for the same rule.
      cashierUserId: openShift ? String(openShift.userId) : req.user?.id,
      overrideByUserId,
    });

    // Completing a return is activity: postpone this shift's idle clock.
    if (openShift) {
      await touchShift(adapter, String(openShift.id));
    }

    logger.info(`Created return: ${returnNumber} for order ${data.originalOrderId}`);
    await audit(req, { action: 'create', entity: 'return', entityId: String(returnData.id), after: returnData });

    res.status(201).json({
      success: true,
      data: returnData,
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
 * PUT /api/returns/:id/status
 * Update return status (approve/reject/complete)
 */
router.put('/:id/status', requirePermission('returns', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const data = updateReturnStatusSchema.parse(req.body);
    const adapter = db.getAdapter();

    const returnData = await adapter.updateReturnStatus(id, {
      status: data.status,
      internalNotes: data.internalNotes,
      approvedBy: data.status === 'approved' ? req.user?.id : undefined,
    });

    if (!returnData) {
      throw new NotFoundError('Return not found');
    }

    logger.info(`Updated return ${id} status to: ${data.status}`);
    await audit(req, { action: 'update', entity: 'return', entityId: id, after: { status: data.status, internalNotes: data.internalNotes } });

    res.json({
      success: true,
      data: returnData,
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
 * POST /api/returns/:id/process-refund
 * Process refund for a return
 */
router.post('/:id/process-refund', requirePermission('returns', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const data = processRefundSchema.parse(req.body);
    const adapter = db.getAdapter();

    // Get the return
    const returnData = await adapter.getReturnById(id);
    if (!returnData) {
      throw new NotFoundError('Return not found');
    }

    // Check if return is approved
    if (returnData.status !== 'approved' && returnData.status !== 'completed') {
      throw new ValidationError('Return must be approved before processing refund');
    }

    // Check if already refunded
    if (returnData.refundStatus === 'processed') {
      throw new ValidationError('Refund already processed for this return');
    }

    // The return's total is the ceiling. `amount` exists for partial refunds, and
    // was previously used unbounded - a caller could refund any sum they liked,
    // or mint a store credit for it.
    const returnTotal = Number(returnData.total ?? 0);
    if (data.amount !== undefined && data.amount > returnTotal) {
      throw new ValidationError(
        `A refund cannot exceed the return's total of $${returnTotal.toFixed(2)}`
      );
    }
    const refundAmount = data.amount ?? returnTotal;
    const isPartial = data.amount !== undefined && data.amount < returnTotal;

    /**
     * Send the money back before writing down that we did.
     *
     * This route used to record every refund method as `completed` and call no
     * processor at all, so a card refund was a row in our database and nothing
     * else — the customer was told they had been refunded and the money never
     * moved. Anything that fails here throws, which leaves the return
     * unrefunded and re-attemptable rather than falsely settled.
     */
    let processorRefund: RefundResult | null = null;
    // A sale paid partly or wholly with membership credit gets that share back as credit, not on the card.
    const originalOrder = returnData.originalOrderId
      ? await adapter.getOrderById(returnData.originalOrderId as string)
      : null;
    // This return's own refund row is left out, so a retry after the restore committed splits the same way
    // and reuses the card refund's idempotency key instead of paying the credit share out on the card.
    const creditRoom =
      originalOrder && data.refundMethod === 'original_payment'
        ? await adapter.getMembershipCreditRefundRoom(String(returnData.originalOrderId), id)
        : null;
    const creditCents = creditRoom
      ? creditRefundCents(creditRoom, toCents(refundAmount), toCents(Number(originalOrder?.total ?? 0)))
      : 0;
    const cardCents = toCents(refundAmount) - creditCents;
    if ((data.refundMethod === 'card' || data.refundMethod === 'original_payment') && cardCents > 0) {
      const chargeId = originalOrder?.cardTransactionId as string | undefined | null;

      if (!chargeId) {
        throw new ValidationError(
          'The original sale has no card payment to refund. Refund this return as cash or store credit instead.'
        );
      }

      const { terminal } = await resolveTerminal(adapter);

      try {
        processorRefund = await terminal.refundCharge({
          chargeId,
          // Omitted on a full refund so the processor returns everything it
          // took, rather than a total we recomputed from our own rounding.
          ...(isPartial || creditCents > 0 ? { amount: cardCents } : {}),
          // Stable across retries: the same return refunded for the same amount
          // is the same refund, so a double-click cannot pay out twice.
          idempotencyKey: `refund:${id}:${cardCents}`,
        });
      } catch (error) {
        if (error instanceof RefundNotSupportedError) {
          throw new UnprocessableEntityError(error.message);
        }
        logger.error(`Card refund failed for return ${id}:`, error);
        throw new UnprocessableEntityError(
          error instanceof Error ? error.message : 'The card refund was not accepted'
        );
      }
    }

    // Process based on refund method
    let storeCreditCode = null;
    if (data.refundMethod === 'store_credit') {
      storeCreditCode = generateStoreCreditCode();
      // Create store credit
      await adapter.createStoreCredit({
        customerId: returnData.customerId,
        customerEmail: returnData.customerEmail,
        returnId: id,
        code: storeCreditCode,
        originalAmount: refundAmount,
        remainingAmount: refundAmount,
        status: 'active',
        expiresAt: Date.now() + (365 * 24 * 60 * 60 * 1000), // 1 year
      });
    }

    // Back onto the gift card(s) the sale was paid with, capped at what each paid. Done before the
    // refund is recorded, like a store credit, so a refusal leaves the return unrefunded.
    if (data.refundMethod === 'gift_card') {
      await refundToCards(req, String(returnData.originalOrderId), refundAmount);
    }

    // Create refund transaction record.
    //
    // The status is what the processor said, not an assumption. A card refund
    // that Stripe accepted but has not settled is `pending`, and one it later
    // reverses stays wrong here until the `refund.failed` webhook lands — that
    // arrives with the webhook work, and until then a pending refund needs
    // checking against the processor.
    const refundTransaction = await adapter.createRefundTransaction({
      returnId: id,
      orderId: returnData.originalOrderId,
      transactionType: isPartial ? 'partial_refund' : 'full_refund',
      amount: refundAmount,
      paymentMethod: data.refundMethod,
      status: processorRefund ? processorRefund.status : 'completed',
      processorTransactionId: processorRefund?.refundId,
      failureReason: processorRefund?.failureReason,
      processedBy: req.user?.id,
    });

    // A refund the processor rejected outright is recorded — the attempt is
    // worth keeping — but the return stays unrefunded so somebody can settle it
    // another way rather than it looking done.
    if (processorRefund?.status === 'failed') {
      logger.error(
        `Card refund for return ${id} failed at the processor: ${processorRefund.failureReason ?? 'no reason given'}`
      );
      throw new UnprocessableEntityError(
        `The card refund was declined${processorRefund.failureReason ? ` (${processorRefund.failureReason})` : ''}. Refund this return as cash or store credit instead.`
      );
    }

    // Free units and credit go back inside one transaction, once per return, before the refund is marked
    // processed so a failure here leaves the refund retryable (the card refund is idempotent).
    await adapter.restoreMembershipBenefitsForReturn(id, creditCents);

    // Update return refund status
    await adapter.updateReturnRefundStatus(id, {
      refundStatus: 'processed',
      refundMethod: data.refundMethod,
      refundProcessedAt: Date.now(),
      storeCreditCode,
      storeCreditAmount: data.refundMethod === 'store_credit' ? refundAmount : 0,
    });

    // Earned points go back in proportion to what was refunded. No-op unless internal loyalty is on.
    if (returnData.originalOrderId) {
      await reverseLoyaltyForRefund({
        orderId: String(returnData.originalOrderId),
        refundId: id,
        refundCents: toCents(refundAmount),
      });
    }

    logger.info(`Processed refund for return ${id}:$${refundAmount} via ${data.refundMethod}`);
    // Money leaving the till is the single most important thing to attribute.
    await audit(req, { action: 'refund', entity: 'return', entityId: id, after: { refundAmount, refundMethod: data.refundMethod } });

    res.json({
      success: true,
      data: {
        refundTransaction,
        storeCreditCode,
        amount: refundAmount,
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

/**
 * POST /api/returns/:id/restock
 * Restock items from a return
 */
router.post('/:id/restock', requirePermission('returns', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const { itemIds } = req.body; // Optional: specific items to restock
    const adapter = db.getAdapter();

    // Get the return with items
    const returnData = await adapter.getReturnById(id);
    if (!returnData) {
      throw new NotFoundError('Return not found');
    }

    // Same gate as processing the refund. Restocking puts goods back on the
    // shelf as sellable, so doing it on a pending return means whoever filed it
    // decides inventory on their own - and the item may never have come back.
    if (returnData.status !== 'approved' && returnData.status !== 'completed') {
      throw new ValidationError('Return must be approved before restocking');
    }

    // Restock items. Idempotent: the adapter only touches rows still flagged
    // `restocked = false`, so a repeated call adds nothing.
    const restockedItems = await adapter.restockReturnItems(id, itemIds);

    logger.info(`Restocked ${restockedItems.length} items from return ${id}`);
    await audit(req, { action: 'restock', entity: 'return', entityId: id, after: { restockedItems } });

    res.json({
      success: true,
      data: {
        restockedCount: restockedItems.length,
        items: restockedItems,
      },
    });
  } catch (error) {
    next(error);
  }
});

export default router;


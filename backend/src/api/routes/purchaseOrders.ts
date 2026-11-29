import { Router, Response, NextFunction } from 'express';
import { z } from 'zod';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requirePermission } from '../middleware/authorize';
import { NotFoundError, ValidationError } from '../../utils/errors';
import { partialUpdate } from '../../utils/zod';
import db from '../../services/database';
import * as pos from '../../services/purchaseOrders';
import { suggestPurchaseOrders } from '../../services/suggestedPurchaseOrders';
import * as documentSend from '../../services/documentSend';

/**
 * Vendors and purchase orders (`inventory` permission: read for lists and detail, write for the rest).
 *
 * GET   /api/vendors, POST /api/vendors, PATCH /api/vendors/:id
 * GET   /api/purchase-orders                 list, ?status= &vendorId= &limit= &offset=
 * GET   /api/purchase-orders/:id             detail with lines
 * POST  /api/purchase-orders                 create a draft (costs are cents; numbers are gap-free)
 * PATCH /api/purchase-orders/:id             edit a draft; `lines` replaces every line
 * GET   /api/purchase-orders/suggested     low-stock variants grouped by last vendor, qty up to 2x threshold
 * GET   /api/purchase-orders/:id/pdf       the order as a PDF download
 * POST  /api/purchase-orders/:id/email     email the PDF to the vendor (status unchanged)
 * POST  /api/purchase-orders/:id/send|cancel|close
 * POST  /api/purchase-orders/:id/receive     { lines: [{ lineId, qty, unitCostCents? }] } adds stock
 *
 * Money in responses is dollars, like invoices. Requests carry cents.
 */

const idSchema = z.string().uuid();
const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Dates are YYYY-MM-DD');
const cents = z.number().int().min(0).max(100_000_000_00);

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0].message);
  return parsed.data;
}

const vendorSchema = z.object({
  name: z.string().trim().min(1).max(255),
  email: z.string().email().max(255).nullable().optional(),
  phone: z.string().max(50).nullable().optional(),
  externalSource: z.string().max(50).nullable().optional(),
  externalId: z.string().max(100).nullable().optional(),
});

const lineSchema = z.object({
  productId: idSchema,
  variantId: idSchema.nullable().optional(),
  qtyOrdered: z.number().int().min(1).max(1_000_000),
  unitCostCents: cents,
  externalSource: z.string().max(50).nullable().optional(),
  externalId: z.string().max(100).nullable().optional(),
});

const createSchema = z.object({
  vendorId: idSchema,
  expectedAt: dateOnly.nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
  lines: z.array(lineSchema).min(1).max(500),
});

const receiveSchema = z.object({
  lines: z
    .array(z.object({ lineId: idSchema, qty: z.number().int().min(1).max(1_000_000), unitCostCents: cents.optional() }))
    .min(1)
    .max(500),
});

const listQuerySchema = z.object({
  status: z.enum(['draft', 'sent', 'partly_received', 'received', 'closed', 'cancelled']).optional(),
  vendorId: idSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const read = requirePermission('inventory', 'read');
const write = requirePermission('inventory', 'write');

export const vendorsRouter = Router();
vendorsRouter.use(authenticate);

vendorsRouter.get('/', read, async (_req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    res.json({ success: true, data: (await db.getAdapter().listVendors()).map(pos.vendorToWire) });
  } catch (error) {
    next(error);
  }
});

vendorsRouter.post('/', write, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    res.status(201).json({ success: true, data: await pos.createVendor(req, parse(vendorSchema, req.body)) });
  } catch (error) {
    next(error);
  }
});

vendorsRouter.patch('/:id', write, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const patch = parse(partialUpdate(vendorSchema), req.body);
    res.json({ success: true, data: await pos.updateVendor(req, parse(idSchema, req.params.id), patch) });
  } catch (error) {
    next(error);
  }
});

const router = Router();
router.use(authenticate);

router.get('/', read, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { limit, offset, ...filter } = parse(listQuerySchema, req.query);
    const { purchaseOrders, total } = await db.getAdapter().listPurchaseOrders(filter, limit, offset);
    res.json({
      success: true,
      data: purchaseOrders.map(pos.purchaseOrderToWire),
      meta: { total, limit, offset, hasMore: offset + purchaseOrders.length < total },
    });
  } catch (error) {
    next(error);
  }
});

router.get('/suggested', read, async (_req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    res.json({ success: true, data: await suggestPurchaseOrders() });
  } catch (error) {
    next(error);
  }
});

router.get('/:id/pdf', read, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const pdf = await documentSend.purchaseOrderPdf(parse(idSchema, req.params.id));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${pdf.filename}"`);
    res.send(pdf.buffer);
  } catch (error) {
    next(error);
  }
});

router.post('/:id/email', write, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    res.json({ success: true, data: { emailStatus: await documentSend.emailPurchaseOrder(req, parse(idSchema, req.params.id)) } });
  } catch (error) {
    next(error);
  }
});

router.get('/:id', read, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const po = await db.getAdapter().getPurchaseOrder(parse(idSchema, req.params.id));
    if (!po) throw new NotFoundError('Purchase order');
    res.json({ success: true, data: pos.purchaseOrderDetailToWire(po) });
  } catch (error) {
    next(error);
  }
});

router.post('/', write, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const body = parse(createSchema, req.body);
    const po = await pos.createPurchaseOrder(req, {
      ...body,
      expectedAt: body.expectedAt ?? null,
      notes: body.notes ?? null,
    });
    res.status(201).json({ success: true, data: pos.purchaseOrderDetailToWire(po) });
  } catch (error) {
    next(error);
  }
});

router.patch('/:id', write, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const patch = parse(partialUpdate(createSchema), req.body);
    const po = await pos.updatePurchaseOrder(req, parse(idSchema, req.params.id), patch);
    res.json({ success: true, data: pos.purchaseOrderDetailToWire(po) });
  } catch (error) {
    next(error);
  }
});

const actions = { send: 'sent', cancel: 'cancelled', close: 'closed' } as const;
for (const [path, action] of Object.entries(actions)) {
  router.post(`/:id/${path}`, write, async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const po = await pos.transitionPurchaseOrder(req, parse(idSchema, req.params.id), action);
      res.json({ success: true, data: pos.purchaseOrderDetailToWire(po) });
    } catch (error) {
      next(error);
    }
  });
}

router.post('/:id/receive', write, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { lines } = parse(receiveSchema, req.body);
    const { purchaseOrder, receivedInFull } = await pos.receivePurchaseOrder(req, parse(idSchema, req.params.id), lines);
    res.json({ success: true, data: { ...pos.purchaseOrderDetailToWire(purchaseOrder), receivedInFull } });
  } catch (error) {
    next(error);
  }
});

export default router;
